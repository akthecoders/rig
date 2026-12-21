import Foundation
import Testing
@testable import HarnessMac

struct CheckoutReadbackTests {
    @Test func comparisonKeepsConsentAndMixedContentSeparateFromCleanliness() throws {
        let id = UUID().uuidString, proof = UUID().uuidString
        let pin = String(repeating:"e",count:64), oid = String(repeating:"a",count:40)
        let time = 1_800_000_000_000, now = Date(timeIntervalSince1970:Double(time)/1000)
        let selected:[[String:String]] = [["name":"lib.ts","fileId":"left"],["name":"main.ts","fileId":"right"]]
        let bundle:Record = ["bundleDigest":pin,"taskRevision":"2","format":"private-text-patch.v1","files":selected,
            "repository":"orbit/writer","base":"main","head":"review"]
        let record:Record = ["status":"reviewed","actionMode":"local_review_only","deliveryId":id,"revision":"3","bundle":bundle,
            "proof":["type":"private_review","proofId":proof,"bundleDigest":pin,"current":true] as Record]
        let patch = try #require(SelectedCheckoutPatch(record,taskRevision:"2",generation:"1"))
        let ask:Record = ["version":1,"status":"consent","root":"/fixture","paths":patch.paths,"expiresAt":time+60000,
            "mode":"checkout_readback_only","consentId":UUID().uuidString]
        #expect(throws:BridgeError.self) { try SelectedCheckoutConsent(ask,patch:patch,now:now) }
        let consent = try SelectedCheckoutConsent(ask,patch:patch,readback:true,now:now)
        #expect(consent.request(patch).str("selection") == "readback")
        let target:Record = ["repository":"orbit/writer","base":"main","head":"review","checkoutGeneration":"1",
            "checkoutInstance":pin,"observedCommit":oid,"headEvidenceDigest":pin]
        let files:[Record] = [
            ["path":"lib.ts","fileId":"left","content":"base","head":"base","mode":"same","index":"matches_head"],
            ["path":"main.ts","fileId":"right","content":"proposed","head":"base","mode":"same","index":"matches_head"]]
        let paths:[Record] = [["path":"lib.ts","status":"verified_clean"],
            ["path":"main.ts","status":"dirty","reason":"worktree_bytes_or_mode_differ_from_head"]]
        let git:Record = ["status":"dirty","tree":oid,"indexEvidenceDigest":pin,"evidenceDigest":pin,"paths":paths]
        let reply:Record = ["schemaVersion":1,"status":"preview","mode":"checkout_readback_only",
            "deliveryId":id,"revision":"3","bundleDigest":pin,"target":target,"cleanliness":git,"coverage":"selected_paths",
            "applicationAllowed":false,"executionAllowed":false,"provenance":"authorized_checkout","effects":[String](),
            "readback":"mixed","files":files,"expiresAt":time+60000,"previewDigest":pin,"verifyId":UUID().uuidString]
        let report = try SelectedCheckoutReport(reply,patch:patch,consent:consent,now:now)
        #expect(report.readback == "mixed")
        #expect(report.comparisons.count == 2)
        #expect(report.recheck(patch,now:now)?.str("selection") == "readback")
        #expect(report.recheck(patch,now:now.addingTimeInterval(60)) == nil)
        var checked = reply.plus(["status":"basis_rechecked"])
        checked.removeValue(forKey:"verifyId")
        let recheck = try SelectedCheckoutReport(checked,patch:patch,root:consent.root,rechecking:report,now:now)
        #expect(recheck.status == .rechecked)
        let invalid:[Record] = [["readback":"already_proposed"],["expiresAt":time+60001],["executionAllowed":true],
            ["files":[files[0],files[1].plus(["text":"withhold"])]],["cleanliness":git.plus(["status":"verified_clean"])]]
        for change in invalid {
            #expect(throws:BridgeError.self) { try SelectedCheckoutReport(reply.plus(change),patch:patch,consent:consent,now:now) }
        }
    }
}
