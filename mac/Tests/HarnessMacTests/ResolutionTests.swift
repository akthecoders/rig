import Foundation
import Testing
@testable import HarnessMac

@MainActor
@Suite("Private reconciliation")
struct ResolutionTests {
    let context = UUID().uuidString, scope = UUID().uuidString, incarnation = UUID().uuidString

    func reply(_ count: Int = 1, generation: String = "7", ttl: Int = 12000, revision: String = "3") throws -> Data {
        let rows: [Record] = (0..<count).map { _ in
            ["projectId":UUID().uuidString, "actionId":UUID().uuidString, "revision":revision, "lifecycle":"archived"]
        }
        let metadata: Record = ["contextId":context,"scopeId":scope,"incarnation":incarnation,
                                "policyVersion":"1","visibilityVersion":"4","generation":generation,"validForMs":ttl]
        var result: Record = ["synthetic":true,"cases":rows,"managedView":metadata]
        if count == 5 { result["nextCursor"] = UUID().uuidString }
        return try JSONSerialization.data(withJSONObject:["ok":true,"result":result] as Record)
    }

    @Test func lateRepliesAndGrantChanges() throws {
        let state = HoldOverlay(), start = ContinuousClock.now
        let id = try #require(state.begin(context,at:start))
        state.receive(try reply(),id:id,current:context,at:start + .seconds(3))
        #expect(state.visible(context,at:start + .seconds(4))?.first?.lifecycle == .archived)
        #expect(state.visible("different context",at:start + .seconds(4)) == nil)
        state.receive(try reply(0),id:id,current:context,check:true,sent:start + .seconds(8),at:start + .seconds(9))
        #expect(state.visible(context,at:start + .seconds(12)) == nil)
        state.receive(try reply(0,generation:"8"),id:id,current:context,check:true,sent:start + .seconds(9),at:start + .seconds(10))
        #expect(state.window == nil)
        state.receive(try reply(),id:id,current:context)
        #expect(state.visible(context) == nil)
        let pending = try #require(state.begin(context))
        state.invalidate()
        state.receive(try reply(),id:pending,current:context)
        #expect(state.visible(context) == nil)
    }

    @Test func pageAndPollingCannotExtendAccess() throws {
        let state = HoldOverlay(), start = ContinuousClock.now
        let first = try #require(state.begin(context,at:start))
        state.receive(try reply(5),id:first,current:context,at:start)
        let second = try #require(state.begin(context,next:true,at:start + .seconds(10)))
        state.receive(try reply(),id:second,current:context,at:start + .seconds(11))
        #expect(state.visible(context,at:start + .seconds(11))?.count == 1)
        #expect(state.visible(context,at:start + .seconds(12)) == nil)
        state.receive(try reply(0,ttl:500),id:second,current:context,check:true,sent:start + .seconds(11),
                      at:start + .milliseconds(11100))
        #expect(state.visible(context,at:start + .milliseconds(11500)) == nil)
    }

    @Test func receiptIsBoundAndCanOnlyBeUsedOnce() throws {
        let state = HoldOverlay()
        let id = try #require(state.begin(context))
        let data = try reply()
        state.receive(data,id:id,current:context)
        let row = try #require(state.visible(context)?.first)
        #expect(state.inspect(row,in:context) == "7")
        var envelope = try #require(try JSONSerialization.jsonObject(with:data) as? Record)
        var result = envelope.obj("result")
        let decision = UUID()
        let proof: Record = ["outcome":"not_applied","revision":"0","evidenceId":UUID().uuidString]
        let detail: Record = ["projectId":row.projectId.uuidString,"taskId":UUID().uuidString,
                              "revision":row.revision,"actionId":row.id.uuidString,"proof":proof]
        result["detail"] = detail
        result["decisionId"] = decision.uuidString
        envelope["result"] = result
        let receipt = try JSONSerialization.data(withJSONObject:envelope)
        state.receiveDetail(receipt,id:id,row:row,current:context,sent:.now)
        #expect(state.detail(context)?.proof?.outcome == .not_applied)
        #expect(state.consume("another") == nil)
        #expect(state.consume(context) == decision)
        #expect(state.consume(context) == nil)
        #expect(state.detail(context) == nil)
        let other = try #require(state.begin(context))
        state.receive(try reply(),id:other,current:context)
        let changed = try #require(state.visible(context)?.first)
        #expect(state.inspect(changed,in:context) == "7")
        state.receiveDetail(receipt,id:other,row:changed,current:context,sent:.now)
        #expect(state.window == nil)
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["RIG_MAC_TEST"] == "1"))
    func archivedResolutionThroughBridge() async throws {
        try await withTimingProfile(resolver:true) { model in
            let context = model.context, state = HoldOverlay()
            try #require(model.hasResolutionView && model.items.isEmpty)
            func request(_ name: String, _ fields: Record = [:]) throws -> Data {
                try JSONSerialization.data(withJSONObject:["operation":"team."+name,
                    "input":fields.plus(["contextId":context])] as Record)
            }
            let id = try #require(state.begin(context))
            let page = try await Bridge.resolutions(request("resolutions"))
            state.receive(page,id:id,current:context)
            let row = try #require(state.visible(context)?.first)
            try #require(row.lifecycle == .archived)
            let generation = try #require(state.inspect(row,in:context))
            let start = ContinuousClock.now
            let response = try await Bridge.resolutionDetail(request("resolutionDetail",[
                "projectId":row.projectId.uuidString.lowercased(),"actionId":row.actionId.uuidString.lowercased(),
                "revision":row.revision,"generation":generation]))
            state.receiveDetail(response,id:id,row:row,current:context,sent:start)
            try #require(state.detail(context)?.proof?.outcome == .not_applied)
            let key = try #require(state.consume(context))
            try await Bridge.confirmResolution(request("resolve",["decisionId":key.uuidString.lowercased(),"confirm":true]))
            let next = try #require(state.begin(context))
            let refreshed = try await Bridge.resolutions(request("resolutions"))
            state.receive(refreshed,id:next,current:context)
            #expect(state.visible(context)?.isEmpty == true)
        }
    }

    @Test func pagesAndMalformedResults() throws {
        let state = HoldOverlay()
        let first = try #require(state.begin(context))
        state.receive(try reply(5),id:first,current:context)
        #expect(state.next(context) != nil)
        let second = try #require(state.begin(context,next:true))
        #expect(state.visible(context) == nil)
        state.receive(try reply(generation:"8"),id:second,current:context)
        #expect(state.window == nil)
        for data in try [reply(6),reply(ttl:12001),reply(revision:"0"),reply(generation:"none"),Data()] {
            let id = try #require(state.begin(context))
            state.receive(data,id:id,current:context)
            #expect(state.window == nil)
        }
        let now = ContinuousClock.now
        let id = try #require(state.begin(context,at:now))
        state.receive(try reply(ttl:300),id:id,current:context,at:now + .milliseconds(300))
        #expect(state.window == nil)
    }
}
