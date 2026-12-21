import AppKit
import SwiftUI
import Testing
import WebKit
@testable import HarnessMac

@MainActor
@Test(.enabled(if:ProcessInfo.processInfo.environment["RIG_MAC_TEST"]=="1"))
func privateSourceRecovery() async throws {
    _ = NSApplication.shared
    try await withTimingProfile { model in
        let feature = try #require(model.assistantTasks.first { $0.str("reference") == "DEV-284" })
        try await model.selectTask(feature)
        let files=model.sourceFiles
        try await files.load(model)
        let input="let note = \"e\u{301}\"\r\n// no terminal newline"
        try await files.add(model,name:"client/notes.ts",kind:"source",contents:input)
        let id=files.selected
        #expect(Array(files.text.utf8)==Array(input.utf8))
        files.text=input+" ✨"
        try await files.flush(model)
        files.closeScope()
        try await files.load(model)
        try await files.open(model,id:id)
        #expect(Array(files.text.utf8)==Array((input+" ✨").utf8))
        let base=try #require(files.file)
        files.selection=NSRange(location:12,length:2)
        let item=try #require(VoiceScreenObservation.Revision(id,base.entry.revision))
        let selection = VoiceScreenObservation.File(item:item,draftRevision:base.entry.draftRevision,diff:false,cursor:files.selection)
        let observed=VoiceScreenObservation(surface:"task",focus:"sourceEditor",controls:["sourceEditor"],file:selection)
        let selected=(base.text as NSString).substring(with:files.selection)
        #expect(observed.matchesSelectionRead(["detail":selected,"summary":selected],snapshot:base))
        #expect(!observed.matchesSelectionRead(["detail":"other","summary":selected],snapshot:base))
        #expect(!observed.matchesDisplay(["kind":"fileDiff","fileId":id,"revision":base.entry.revision,"draftRevision":base.entry.draftRevision]))
        _ = try await model.rpc("file.replace",["fileId":id,"expectedRevision":base.entry.revision,
            "baseDigest":base.entry.baseDigest,"text":"external"],scoped:true)
        let changed=try await files.currentSnapshot(model,id:id)
        #expect(changed.entry.conflict && changed.base=="external" && changed.originalBase==input)
        #expect(!observed.matchesSelectionRead(["detail":selected,"summary":selected],snapshot:changed))
        try await files.load(model)
        #expect(files.selection.length==0 && files.diff==nil)
    }
}

@Test func adaptiveSelectionPreservesPrivateScope() throws {
    let local:Record = ["id":"p","authority":"local","available":true,"lab":false,"checkoutGeneration":"1"]
    func selection(_ info:Record, _ filter:String, _ task:String?) -> AdaptiveSelection? {
        AdaptiveSelection(projects:[info],filter:filter,taskProject:task)
    }
    let all = try #require(selection(local,"",nil))
    #expect(all.project.isEmpty && !all.work)
    let scoped = try #require(selection(local,"","p"))
    #expect(scoped.project == "p" && scoped.work)
    #expect(selection(local,"p",nil)?.work == false)
    #expect(selection(local,"missing",nil) == nil)
    #expect(selection(local,"","") == nil)
    #expect(selection(local.plus(["checkoutGeneration":"2"]),"","p") != scoped)
    let invalid:[Record] = [["authority":"shared"],["lab":true],["available":false],["detached":true]]
    for fields in invalid {
        #expect(selection(local.plus(fields),"","p") == nil)
        #expect(selection(local.plus(fields),"p",nil) == nil)
    }
}

@Test func snapshotPathsRequireAnExactCommonDirectory() {
    let names=["api service/Core/index.ts","api service/Core/test.ts"]
    #expect(DeliverySnapshotPaths.roots(names) == ["api service","api service/Core"])
    #expect(DeliverySnapshotPaths.roots(["API/file","api/other"]).isEmpty)
    #expect(DeliverySnapshotPaths.roots(["api/file","api-old/other"]).isEmpty)
    #expect(DeliverySnapshotPaths.repositoryPath("api-old/index.ts",root:"api") == nil)
    #expect(DeliverySnapshotPaths.repositoryPath(names[0],root:"api service") == "Core/index.ts")
    #expect(DeliverySnapshotPaths.snapshot("Core/index.ts",root:"api service") == names[0])
    #expect(DeliverySnapshotPaths.label("Core/index.ts",root:"api service") == names[0]+" → Core/index.ts")
    #expect(DeliverySnapshotPaths.label(names[0],root:"") == names[0])
}

@Test func guideRejectsUnregisteredActions() throws {
    #expect(GuideTarget.from("Show me the documents.") == .documents)
    #expect(GuideTarget.from("Open attached tab history") == .attachedHistory)
    for input in ["Approve","Accept suggestion","Send","Open URLs","Open files and run","Read my screen"] {
        #expect(GuideTarget.from(input)==nil)
    }
    for url in ["https://example.invalid","file:///etc/hosts","http://127.0.0.1/",
                "rig-guide-fixture://training/history?extra","rig-guide-fixture://training/overview#x",
                "rig-guide-fixture://other/overview","rig-guide-fixture://training/asset.css"] {
        let request=URLRequest(url:try #require(URL(string:url)))
        #expect(WebGuideFixture.route(for:request)==nil)
    }
    var request=URLRequest(url:WebGuideRoute.history.url)
    #expect(WebGuideFixture.route(for:request) == .history)
    request.httpMethod="POST"
    #expect(WebGuideFixture.route(for:request)==nil)
}

// Use a real URL sink on IPv4 loopback. No script, media, popup, redirect
// or page navigation may reach even this listener.
@Test(.enabled(if:ProcessInfo.processInfo.environment["RIG_WEBKIT_TEST"]=="1"))
@MainActor func attachedFixtureContainment() async throws {
    _ = NSApplication.shared
    let fd=socket(AF_INET,SOCK_STREAM,0)
    try #require(fd >= 0)
    defer { Darwin.close(fd) }
    var address=sockaddr_in()
    address.sin_len=UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family=sa_family_t(AF_INET)
    address.sin_addr.s_addr=inet_addr("127.0.0.1")
    var size=socklen_t(address.sin_len)
    let bound=withUnsafeMutablePointer(to:&address){ pointer in
        pointer.withMemoryRebound(to:sockaddr.self,capacity:1){
            guard Darwin.bind(fd,$0,size)==0 else {return false}
            return getsockname(fd,$0,&size)==0
        }
    }
    try #require(bound && Darwin.listen(fd,4)==0)
    try #require(fcntl(fd,F_SETFL,O_NONBLOCK)==0)
    let sink=try #require(URL(string:"http://127.0.0.1:\(UInt16(bigEndian:address.sin_port))/denied"))
    let fixture=WebGuideSession()
    let win=NSWindow(contentRect:NSRect(x:30,y:30,width:520,height:310),styleMask:.borderless,backing:.buffered,defer:false)
    win.isReleasedWhenClosed=false
    defer { fixture.detach();win.close() }
    let host=NSHostingView(rootView:WebGuideView(session:fixture))
    win.contentView=host
    win.orderBack(nil)
    @MainActor func find(_ v:NSView) -> WKWebView? {
        if let web=v as? WKWebView { return web }
        for child in v.subviews { if let found=find(child) { return found } }
        return nil
    }
    for probe in 0..<3 {
        fixture.attach()
        for _ in 0..<100 {
            if fixture.isVisible(.history) { break }
            try await Task.sleep(for:.milliseconds(50))
        }
        let web=try #require(find(host))
        try #require(fixture.verifiedURL==WebGuideRoute.overview.url)
        #expect(!web.configuration.websiteDataStore.isPersistent)
        #expect(!web.configuration.defaultWebpagePreferences.allowsContentJavaScript)
        switch probe {
        case 0:
            let ok=await fixture.activate(.history,permitted:{true})
            try #require(ok && fixture.verifiedURL==WebGuideRoute.history.url)
            let refused=await fixture.activate(.overview,permitted:{false})
            #expect(!refused)
        case 1:
            web.load(URLRequest(url:sink))
        default:
            let target=sink.absoluteString
            web.loadHTMLString("<img src='\(target)'><iframe src='\(target)'></iframe><meta http-equiv=refresh content='0;url=\(target)'><script>window.open('\(target)')</script>",baseURL:nil)
        }
        try await Task.sleep(for:.milliseconds(300))
        #expect(fixture.attachmentID==nil && fixture.verifiedURL==nil)
        let connection=Darwin.accept(fd,nil,nil)
        let code=errno
        if connection>=0 { Darwin.close(connection) }
        #expect(connection == -1 && code == EAGAIN, "Unexpected loopback connection during fixture probe \(probe)")
        fixture.detach()
    }
}

// Actual Swift state, Chrome and Studio on one private daemon and session.
@Test(.enabled(if:ProcessInfo.processInfo.environment["RIG_CONTINUITY_TEST"]=="1"))
@MainActor func privateThreeClientInterrupt() async throws {
    _ = NSApplication.shared
    let playwright=try #require(ProcessInfo.processInfo.environment["RIG_PLAYWRIGHT"])
    try await withTimingProfile { model in
        var vars=Bridge.clientEnvironment
        let home=try #require(vars["HARNESS_HOME"])
        let checkout=home+"/private-checkout"
        try FileManager.default.createDirectory(atPath:checkout,withIntermediateDirectories:false)
        let sentinel=checkout+"/boundary.ts"
        try "// untouched".write(toFile:sentinel,atomically:true,encoding:.utf8)
        let project=try await model.rpc("project.add",["root":checkout,"name":"Parcel drill"])
        try await model.refresh()
        model.activeProject = project.str("id")
        try await model.create("Parcel boundary drill","Check the export limit","feature",model.activeProject)
        let feature=model.work, session=model.session, files=model.sourceFiles
        try #require(!session.isEmpty)
        try await files.load(model)
        try await files.add(model,name:"request.md",kind:"ticket",contents:"Let sendParcel() accept 5 MB")
        try await files.add(model,name:"contract.md",kind:"contract",contents:"Maximum payload 1 MiB")
        try await files.add(model,name:"tests/boundary.ts",kind:"test",contents:"// old")
        let file=files.selected
        files.text="// from Mac · 5 MB"
        let node=try #require(vars["HARNESS_NODE"]), cli=try #require(vars["HARNESS_CLI"])
        let root=URL(fileURLWithPath:cli).deletingLastPathComponent().deletingLastPathComponent()
        @MainActor func helper(_ args:[String]) async throws -> String {
            let child=Process(), output=Pipe()
            child.executableURL=URL(fileURLWithPath:node)
            child.currentDirectoryURL=root
            child.arguments=["scripts/verify-continuity.mjs"] + args + [project.str("id"),feature.str("workItemId"),feature.str("taskId"),session,file]
            vars["RIG_PLAYWRIGHT"]=playwright
            child.environment=vars
            child.standardOutput=output
            child.standardError=FileHandle.nullDevice
            try child.run()
            defer { if child.isRunning { child.terminate() } }
            for _ in 0..<450 {
                if !child.isRunning { break }
                try await Task.sleep(for:.milliseconds(100))
            }
            try #require(!child.isRunning)
            let message=String(decoding:try output.fileHandleForReading.readToEnd() ?? Data(),as:UTF8.self)
            try #require(child.terminationStatus == 0,"\(message.prefix(45))")
            return message.trimmingCharacters(in:.whitespacesAndNewlines)
        }
        let alertTask = try await helper(["--page"])
        try #require(UUID(uuidString:alertTask) != nil)
        try await model.inbox()
        let incoming = model.items.filter { $0.str("taskId") == alertTask }
        try #require(incoming.count == 1 && incoming[0].str("projectId") == project.str("id"))
        try #require(files.selected == file && files.text == "// from Mac · 5 MB" && model.session == session)
        try await model.selectTask(incoming[0])
        try #require(model.isIncident && model.session != session)
        let investigation = try await model.rpc("journey.get",scoped:true)
        let analysis = try #require(investigation.rows("stages").dropFirst().first)
        try #require(analysis.obj("analysis").str("text").contains("1375 milliseconds"))
        try #require(analysis["reviewToken"] == nil)
        try await model.selectTask(feature)
        try #require(model.session == session)
        try await files.load(model)
        try #require(files.selected == file && files.text == "// from Mac · 5 MB")
        let proposal=files.proposal
        @MainActor func prepare() async throws {
            try await proposal.prepare(model,purpose:"design",transport:"local",fileIDs:nil)
            try await proposal.start(model)
            for _ in 0..<15 {
                if proposal.finished { break }
                try await proposal.progress(model,id:proposal.investigationID)
            }
            try await proposal.inspect(model)
            try #require(proposal.card.str("text").contains("1048576 bytes"))
        }
        try await prepare()
        let criteria: [Record] = [["sourceIds":[file],"type":"contains","query":"from browser · boundary"]]
        let newGoal = try await model.rpc("goal.open", ["expectedTaskRevision":model.taskRevision,
            "outcome":"Observe the same private draft in all clients","criteria":criteria], scoped:true)
        let goalID = newGoal.str("goalId")
        let stalePlan = try await model.rpc("goal.preview",
            ["goalId":goalID,"expectedRevision":newGoal.str("revision")],scoped:true)
        try #require(!stalePlan.str("previewId").isEmpty)
        let message = try await helper([])
        try #require(message == "verified","\(message.prefix(45))")
        do {
            try await proposal.createDocument(model)
            Issue.record("Accepted an out-of-date review.")
        } catch let error as RequestError {
            try #require(["STALE_REVISION","NOT_AVAILABLE"].contains(error.code))
        }
        try await files.load(model)
        try #require(files.text.hasSuffix("// from browser · boundary + 1"))
        do {
            try await model.rpc("goal.start",["goalId":goalID,"previewId":stalePlan.str("previewId"),
                "expectedRevision":stalePlan.str("revision")],scoped:true)
            Issue.record("A read was accepted after a cross-client revision change.")
        } catch let error as RequestError {
            try #require(error.code == "STALE_REVISION")
        }
        let revised = try await model.rpc("goal.preview",
            ["goalId":goalID,"expectedRevision":stalePlan.str("revision")],scoped:true)
        let assessed = try await model.rpc("goal.start",["goalId":goalID,"previewId":revised.str("previewId"),
            "expectedRevision":revised.str("revision")],scoped:true)
        try #require(assessed.str("status") == "verified")
        try await prepare()
        try await proposal.createDocument(model)
        try #require(!model.body.str("documentId").isEmpty)
        try #require(try String(contentsOfFile:sentinel,encoding:.utf8) == "// untouched")
        try #require(try FileManager.default.contentsOfDirectory(atPath:checkout) == ["boundary.ts"])
    }
}

@MainActor
@Test(.enabled(if:ProcessInfo.processInfo.environment["RIG_MAC_TEST"]=="1"))
func learnsNextStepFromPrivateActions() async throws {
    try await withTimingProfile { model in
        let dir = URL(fileURLWithPath:"/private/tmp/rig-workshop-\(UUID().uuidString)",isDirectory:true)
        try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
        defer { try? FileManager.default.removeItem(at:dir) }
        let project = try await model.rpc("project.add",["name":"Workshop","root":dir.path]).str("id")
        try await model.refresh()
        let personal = model.sourceFiles.presentation
        for i in 1...4 {
            try await model.create("Venue \(i)", "Check availability", "local", project)
            try #require(model.selected && model.source == project)
            if i == 1 {
                await personal.refresh(model)
                let initial = try #require(personal.current(model))
                #expect(!initial.nextStepLearning)
                try await personal.configure(model,revision:initial.revision,learning:false,patternLearning:false,
                                             nextStepLearning:true,schedule:nil)
            }
            let before = try #require(personal.checkpointRequest(model))
            try await model.rpc("goal.open",["expectedTaskRevision":model.taskRevision,"outcome":"Review room capacity"],scoped:true)
            let after = try #require(personal.checkpointRequest(model))
            #expect(after != before)
            if i < 4 {
                try await model.rpc("document.create",["title":"Venue notes","expectedRevision":"0"],scoped:true)
            } else {
                model.next = "Preserve this private edit"
                model.dirtyNote = true
                let active = await personal.refreshCheckpoint(model,request:after)
                #expect(active)
                let hints = try #require(TaskSuggestionSnapshot(model))
                let hint = try #require(hints.nextStep)
                #expect(hint.suggestion.contains("create a document"))
                #expect(hint.reason.contains("3 of 3"))
                #expect(TaskSuggestionSnapshot(model,now:hint.expiry) == nil)
                try await personal.dismissNextStep(model,scope:hints.scope,hint:hint)
                #expect(TaskSuggestionSnapshot(model) == nil)
                #expect(model.dirtyNote && model.next == "Preserve this private edit")
                let listing = try await model.rpc("document.list",scoped:true)
                #expect(listing.rows("documents").isEmpty)
            }
        }
    }
}

@Test func goalOptionReviewIsScopedAndExpires() throws {
    let now=Date(timeIntervalSince1970:100)
    var goal:Record=["goalId":"one","revision":"2","reviewToken":"current","status":"blocked",
                     "criteria":[["query":"Check availability"]]]
    var result:Record=["version":1,"goalId":"one","revision":"2","reviewToken":"current","expiresAt":105000.0,
                       "checks":[["number":1,"advice":"Review","skills":[Record](),"connectors":[Record]()] as Record],
                       "catalog":["sources":["labels"],"status":"available","token":"once"] as Record]
    let review=try GoalOptionReview(result,goal:goal,compared:false,now:now)
    #expect(review.token=="once")
    #expect(!review.current(goal,now:now.addingTimeInterval(5)))
    let names=[["source":"labels","name":"getAvailability","kind":"tool"]]
    result["checks"]=[["number":1,"advice":"Review","skills":[Record](),"connectors":names] as Record]
    #expect(throws:(any Error).self) { try GoalOptionReview(result,goal:goal,compared:false,now:now) }
    let compared=try GoalOptionReview(result,goal:goal,compared:true,now:now)
    #expect(compared.token.isEmpty)
    var filtered = result
    filtered["catalog"] = ["status":"compared","sources":["labels"],"matchedResources":0] as Record
    let empty = try GoalOptionReview(filtered,goal:goal,compared:true,filtered:true,now:now)
    #expect(empty.matchedResources == 0)
    #expect(throws:(any Error).self) { try GoalOptionReview(filtered,goal:goal,compared:true,now:now) }
    filtered["catalog"] = ["status":"compared","sources":["labels"],"matchedResources":3] as Record
    #expect(throws:(any Error).self) { try GoalOptionReview(filtered,goal:goal,compared:true,filtered:true,now:now) }
    goal["reviewToken"]="superseded"
    #expect(!compared.current(goal,now:now))
    #expect(throws:(any Error).self) { try GoalOptionReview(result,goal:goal,compared:true,now:now) }
}

@Test func privateGoalChecksRetainTheirScope() throws {
    let goal:Record=["goalId":"one","revision":"3","reviewToken":"pinned","outcome":"Review","automaticCriteria":false,
        "criteria":[["type":"research","query":"Check status"],
                    ["type":"research","query":"Compare sources","crossCheck":true,"sourceIds":["mapped"],"maxAgeSeconds":120],
                    ["type":"human","query":"Approve plan","after":2]] as [Record]]
    var draft=try #require(GoalCriteriaDraft(revising:goal))
    #expect(!draft.canRemove(2))
    draft.remove(1)
    let fields=try #require(draft.fields(taskRevision:"2"))
    #expect(fields["budget"] == nil)
    #expect(fields.str("reviewToken") == "pinned")
    #expect(fields.str("expectedRevision") == "3")
    let checks=fields.rows("criteria")
    #expect(checks.count == 2)
    #expect(checks[0]["crossCheck"] as? Bool == true)
    #expect(checks[0]["sourceIds"] as? [String] == ["mapped"])
    #expect(checks[0].int("maxAgeSeconds") == 120)
    #expect(checks[1].int("after") == 1)
    var automatic=goal
    automatic["automaticCriteria"]=true
    let replanned=try #require(GoalCriteriaDraft(revising:automatic))
    #expect(replanned.fields(taskRevision:"2")?["criteria"] == nil)
}

@Test func privateResourceAndBridgePreviewsBindAnExactSource() throws {
    let now=Int(Date.now.timeIntervalSince1970*1000)
    let goal:Record=["goalId":"one","revision":"2","reviewToken":"current","status":"open"]
    let source:Record=["resourceToken":"only","source":"labels","name":"readMe","protocol":"current",
                       "endpoint":"http://127.0.0.1:4185/mcp","mimeType":"text/plain"]
    let catalog:Record=["sources":["labels"],"status":"compared","resources":[source],"omittedResources":4]
    let options=try GoalOptionReview(goal.plus(["version":1,"expiresAt":Double(now+30000),"checks":[Record](),"catalog":catalog]),goal:goal,compared:true)
    #expect(options.omittedResources == 4)
    let choice=try #require(options.resources.first)
    var reply=goal.plus(source).plus(["version":1,"verification":"supplied_text_only","previewId":"id",
        "previewDigest":String(repeating:"1",count:64),"text":"untrusted","observedAt":now,"expiresAt":now+25000])
    let receipt=try GoalResourceReview(reply,choice:choice,options:options,goal:goal)
    #expect(receipt.text == "untrusted")
    reply["endpoint"]="http://127.0.0.1:4190/mcp"
    #expect(throws:(any Error).self) { try GoalResourceReview(reply,choice:choice,options:options,goal:goal) }

    let watch:Record=["interval":5,"seconds":60]
    let target:Record=["repositorySourceId":"repo","ref":"trunk","endpoint":"http://127.0.0.1:4185/rig/v1/revisions"]
    let request=target.plus(["version":1,"generation":1,"watch":watch])
    let remote:Record=["repositorySourceId":"repo","ref":"trunk","commit":"head","observedAt":now]
    var preview:Record=["previewId":"once","expiresAt":now+30000,"generation":1,"verification":"supplied_observation",
                        "target":target.plus(["repository":"example/sample"]),"remote":remote,"watch":watch]
    _ = try RevisionBridgeReview(preview,request:request,repository:"example/sample")
    preview["watch"]=["interval":5,"seconds":90]
    #expect(throws:(any Error).self) { try RevisionBridgeReview(preview,request:request,repository:"example/sample") }
}

@Test func privateRegionReviewUsesExactBytes() {
    let text="a🙂\r\nquota=1\r\nquota=1\r\nlast"
    let lines=ChangeSourceLines(text)
    let selection=ChangeLineFocus.Span(fileId:"a",startLine:3,endLine:3)
    #expect(lines.count == 4)
    #expect(lines.excerpt(selection) == "quota=1\r\n")
    #expect(lines.preservesOutside(selection,candidate:"a🙂\r\nquota=1\r\nquota=9\r\nlast"))
    #expect(!lines.preservesOutside(selection,candidate:"a🙂\r\nquota=9\r\nquota=1\r\nlast"))
    #expect(!lines.preservesOutside(selection,candidate:text+"!"))
    #expect(ChangeSourceLines("a\n").count == 1)
    #expect(ChangeSourceLines("").count == 1)
}

@Test func voiceProposalPreservesSlotsWithoutApprovals() throws {
    let left="f0000000-0000-4000-8000-000000000001",right="10000000-0000-4000-8000-000000000002"
    let edits:[Record]=[["fileId":left,"text":"queue = 2\n"],["fileId":right,"text":"# sample\r\n"]]
    let selection:Record=["fileIds":[left,right],"expectedTaskRevision":"7","instruction":"Increase queue size"]
    var reply:Record=["version":1,"source":"fallback","basis":String(repeating:"a",count:64),
        "previewDigest":String(repeating:"f",count:64),"selection":selection,"edits":edits]
    func check(_ revision:String="7", _ connected:Bool=true, _ fallback:Bool=true) -> Bool {
        VoiceCodeProposal.payload(reply,taskRevision:revision,connected:connected,fallbackAllowed:fallback) != nil
    }
    let current=try #require(VoiceCodeProposal.payload(reply,taskRevision:"7",connected:true,fallbackAllowed:true))
    #expect(current.0 == .fallback)
    #expect(current.2 == [left,right])
    #expect(current.3.last?.text == "# sample\r\n")
    #expect(!check("8"))
    #expect(!check("7",true,false))
    #expect(!check("7",false))
    reply["source"]="local"
    #expect(!check())
    #expect(check("7",false))
    reply["source"]="primary"
    #expect(check("7",true,false))
    reply["repairKey"]="unexpected"
    #expect(!check())
    reply["repairKey"]=nil
    reply["edits"]=Array(edits.reversed())
    #expect(!check())
    reply["edits"]=edits
    reply["selection"]=selection.plus(["fileIds":[left,left]])
    #expect(!check())
}
