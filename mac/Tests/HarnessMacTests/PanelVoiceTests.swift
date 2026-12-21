import Foundation
import Testing
@testable import HarnessMac

@MainActor struct PanelVoiceTests {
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
