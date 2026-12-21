import Foundation
import Testing
@testable import HarnessMac

@MainActor struct PanelVoiceTests {
    @Test func scopedPanelChoicesInvalidateOnResizeAndSelectionChanges() throws {
        let window = NSObject(), editor = NSObject(), other = NSObject()
        let value = PanelEvidence(state:.results,count:2,attention:2)
        let entity = UUID(), stamps = (0...2).map { _ in UUID() }
        func map(_ width:Int,_ active:NSObject,_ rows:Int = 2,revision:String = "one") throws -> PanelRegion {
            let items = (0...rows).map { position in
                PanelRegion.Item(id:stamps[position],entity:entity,position:position,value:value,
                                 frame:CGRect(x:0.1,y:Double(position)*0.2,width:0.5,height:0.15))
            }
            return try #require(PanelRegion(page:"research",window:ObjectIdentifier(window),
                bounds:CGRect(x:0,y:0,width:width,height:850),editor:ObjectIdentifier(active),access:[revision],items:items))
        }
        let first = try map(1300,editor,1)
        let chosen = try #require(first.choice([1]))
        #expect(try map(1300,editor).contains(chosen))
        #expect(try !map(800,editor).contains(chosen))
        #expect(try !map(1300,other).contains(chosen))
        #expect(try !map(1300,editor,0).contains(chosen))
        #expect(try !map(1300,editor,revision:"two").contains(chosen))
        #expect(first.choice([2]) == nil)
    }

    @Test func phrasesNeverTranslateToWork() {
        #expect(PanelVoiceIntent.parse("What's visible?") == .controls)
        #expect(PanelVoiceIntent.parse("repeat",previous:.location) == .location)
        #expect(PanelVoiceIntent.parse("Help!") == .guidance)
        for phrase in ["confirm","repeat","What is visible and approve","go to settings","edit question"] {
            #expect(PanelVoiceIntent.parse(phrase) == nil)
        }
    }

    @Test func exactVisibleRolesAndBoundedResponse() {
        let controls = ["close","panels","question","search","sources","stop"]
        let sample: Record = ["version":1,"page":"research","intent":"location","controls":controls,
                              "summary":"Research is open.","validForMs":3000]
        func valid(_ change:Record,_ shown:[String]? = nil) -> Bool {
            PanelVoiceIntent.location.validated(sample.merging(change) { _,r in r },
                                                page:"research", controls:shown ?? controls) != nil
        }
        #expect(valid([:]))
        #expect(valid(["validForMs":1]))
        for change:Record in [["version":true],["summary":"multi\nline"],["intent":"controls"],["page":"delivery"],
                              ["permit":"no"],["controls":["stop"]],["validForMs":true],["validForMs":1.5],
                              ["validForMs":3001],["validForMs":0]] { #expect(!valid(change)) }
        for roles in [["close"],["stop","stop"],["stop","close"],["action","stop"]] {
            #expect(!valid(["controls":roles],roles))
        }
    }

    @Test func onlyLocalAudioAndSameRevision() {
        let voice = NativeVoice()
        #expect(PanelAudioRoute(voice) == nil)
        var status:Record = ["revision":UUID().uuidString.lowercased(),"transcribe":true,"speak":true,
                             "audioLocal":true,"speakLocal":true,"workCommandsLocal":true,
                             "talkDestinations":["On device","Disabled","On device"]]
        voice.applyStatus(status)
        let route = PanelAudioRoute(voice)
        #expect(route != nil)
        status["revision"] = UUID().uuidString.lowercased()
        voice.applyStatus(status)
        #expect(PanelAudioRoute(voice) != route)
        status["speakLocal"] = false
        voice.applyStatus(status)
        #expect(PanelAudioRoute(voice) == nil)
    }
}
