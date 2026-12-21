import Foundation
import Testing
@testable import HarnessMac

struct ImportedRecoveryTests {
    private func page(_ body: String) throws -> WebGuideImportedPage {
        try WebGuideImportedPage.parse(Data("<html><body>\(body)</body></html>".utf8)).named("orders")
    }

    @Test func lessonPreflightRequiresEachPageAndRestartsAfterReplacingCompletedSteps() throws {
        let a=try page("<button id='orders'>Orders</button><button id='stock'>Stock</button>")
        let b=try page("<button id='stock'>Stock</button><button id='orders'>Order list</button>")
        let rows=WebGuideOutlineReview(previous:a.targets,page:b).rows
        #expect(rows.map(\.state) == [.replacement,.exact])
        let next=try page("<button id='approve'>Review</button>").named("queue")
        let one=try #require(a.targets.first)
        let two=try #require(next.targets.first)
        let anchor=WebGuideImportedAnchor(pageID:a.id,target:one)
        let other=WebGuideImportedAnchor(pageID:next.id,target:two)
        let lesson=WebGuideLessonReview(steps:[anchor,other,other],pages:[b],previous:[a.id:a.targets])
        #expect(lesson.rows.map(\.state) == [.replacement,.missingPage,.missingPage])
        #expect(lesson.missingPageIDs == ["queue"])
        #expect(lesson.exactCount == 0)
        #expect(lesson.restartRequired(at:1,replacing:[a.id]))
        #expect(!lesson.restartRequired(at:1,replacing:[next.id]))
        let restored=WebGuideLessonReview(steps:[anchor,other],pages:[a,next])
        #expect(restored.exactCount == 2)
        let duplicate=try page("<button>Orders</button><button>Orders</button>")
        let match=WebGuideOutlineReview(previous:duplicate.targets,page:a)
        #expect(match.rows.filter { $0.state == .ambiguous }.count == 2)
    }

    @Test func changedLabelSuggestsOnlyAfterComparingTheOldControl() throws {
        let old = try page("<button id='orders'>Orders</button>")
        let original = try #require(old.targets.first)
        let key = WebGuideImportedAnchor(pageID:old.id,target:original)
        let changed = try page("<button id='orders'>Order list</button>")
        let new = try #require(changed.targets.first)
        #expect(key.resolve(in:[old]) == original)
        #expect(key.resolve(in:[changed]) == nil)
        #expect(key.recovery(in:[changed]) == .missing)
        #expect(key.recovery(in:[changed],previous:old.targets) == .replacement(new))
        for body in ["<button id='orders'>Purchases</button><button id='other'>Orders</button>",
                     "<button id='orders'>Orders</button><button id='orders'>Customers</button>",
                     "<button>Orders</button><button>Orders</button>"] {
            let ambiguous = try page(body)
            #expect(key.recovery(in:[ambiguous],previous:old.targets) == .ambiguous)
            #expect(key.resolve(in:[ambiguous]) == nil)
        }
        let role = try page("<h2 id='orders'>Orders</h2>")
        #expect(key.recovery(in:[role],previous:old.targets) == .missing)
        #expect(key.recovery(in:[old,old]) == .ambiguous)
        let encoded = try JSONEncoder().encode(key)
        #expect(!String(decoding:encoded,as:UTF8.self).contains("Orders"))
    }

    @Test func reloadingAnIdenticalPageInvalidatesTheHighlight() throws {
        let body = "<button id='orders'>Orders</button>"
        let first = try page(body), second = try page(body)
        let target = try #require(first.targets.first)
        let observation = WebGuideImportedObservation(page:first,target:target)
        #expect(observation.matches(observation,on:first))
        #expect(!observation.matches(nil,on:first))
        #expect(!observation.matches(observation,on:second))
        #expect(!observation.matches(WebGuideImportedObservation(page:first,target:target),on:first))
    }
}
