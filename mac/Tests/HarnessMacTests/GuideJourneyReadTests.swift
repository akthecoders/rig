import Foundation
import Testing
@testable import HarnessMac

@MainActor
@Suite struct GuideJourneyReadTests {
    // The loopback server in scripts/verify-guide-page.mjs independently
    // checks the exact request sequence, method and absence of credentials.
    @Test(.enabled(if:ProcessInfo.processInfo.environment["RIG_GUIDE_PAGE_FIXTURE"] != nil))
    func repeatStopsAtChangedLinkChangedResultAndExpiredSession() async throws {
        let port = try #require(ProcessInfo.processInfo.environment["RIG_GUIDE_PAGE_FIXTURE"].flatMap(Int.init))
        let session = GuideJourneySession(tab:"overview",project:"fixture")
        defer { session.end() }
        let access = GuideJourneySession.Access(model:RigState(),revision:"1",foreground:{ true },
            verify:{ current in guard current() else { throw CancellationError() } })
        func idle() async throws {
            for _ in 0..<500 where session.busy { try await Task.sleep(for:.milliseconds(20)) }
            try #require(!session.busy)
        }
        func approve() async throws {
            let review = try #require(session.pending)
            #expect(!session.confirmed)
            session.approve(review,access:access)
            #expect(!session.busy && session.pending?.id == review.id)
            session.confirmed = true
            session.approve(review,access:access)
            #expect(session.pending == nil)
            try await idle()
        }
        session.url = "http://127.0.0.1:\(port)/walk/index/red"
        session.input = "red"
        session.stageStart()
        try await approve()
        let page = try #require(session.page)
        session.stageLink(try #require(page.links.first),on:page.presentation)
        try await approve()
        let result = try #require(session.page)
        session.chooseHeading("Current red",on:result.presentation,access:access)
        try await idle()
        session.finish()
        try #require(session.phase == .finished && session.steps.count == 1)
        let steps = session.steps
        session.replacement = "blue"
        session.stageRepeat()
        try await approve()
        try #require(session.phase == .finished && session.steps == steps)
        #expect(session.visits.first?.heading == "Current blue")
        let known = session.visits

        for color in ["amber","purple"] {
            session.replacement = color
            session.stageRepeat()
            try await approve()
            try #require(session.phase == .drift && session.canReteach)
            #expect(session.visits.isEmpty && !session.saved && !session.automatic)
            let prior = try #require(session.prior)
            #expect(prior.visits == known)
            #expect(session.page?.headings == (color == "amber" ? ["Overview"] : ["Updated purple"]))
            session.restore(prior.id,access:access)
            try await idle()
            #expect(session.phase == .finished && session.visits == known && session.input == "blue")
        }
        session.replacement = "grey"
        session.stageRepeat()
        try await approve()
        #expect(session.phase == .ended && session.pending == nil && session.prior == nil)
        #expect(session.page == nil && session.visits.isEmpty && session.target == nil)
        #expect(session.input.isEmpty && session.url.isEmpty && session.replacement.isEmpty)
    }
}
