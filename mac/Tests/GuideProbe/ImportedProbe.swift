// Appended only to the disposable copy of WebGuideImportedTeaching.swift so
// the same private SwiftUI callbacks that own each approval can be exercised.
@MainActor private enum RevisionProbe {
    static var interrupt=false
    static var done=false
    static var started=false
}

extension Launcher {
    func runImported() async throws {
        let model=RigState()
        let root=try require(ProcessInfo.processInfo.environment["HARNESS_HOME"])+"/copies"
        try FileManager.default.createDirectory(atPath:root,withIntermediateDirectories:false)
        try await model.refresh()
        let project=try await model.rpc("project.add",["name":"Catalog","root":root]).str("id")
        try await model.refresh()
        model.activeProject=project
        try await model.create("Compare counts","Check reports","feature",project)
        let scope=try require(WebGuideImportScope(model:model))
        let panel=NSPanel(contentRect:NSRect(x:0,y:0,width:1140,height:810),styleMask:[.titled,.nonactivatingPanel],backing:.buffered,defer:false)
        panel.level = .floating
        panel.isReleasedWhenClosed=false
        panel.hidesOnDeactivate=false
        panel.title="Rig • Local procedure verification"
        let host=NSHostingView(rootView:WebGuideImportedTeaching(model:model,scope:scope,close:{})
            .environment(\.scenePhase,.active))
        panel.contentView=host
        defer { panel.close() }
        panel.center()
        panel.orderFrontRegardless()
        panel.makeKey()
        model.guide.bindWindow(panel)
        let deadline=ContinuousClock.now + .seconds(36)
        while !RevisionProbe.done && ContinuousClock.now < deadline {
            try await Task.sleep(for:.milliseconds(80))
        }
        try require(RevisionProbe.done,"The isolated procedure did not finish in the foreground.")
    }
}

extension WebGuideImportedTeaching {
    fileprivate func probeIfRequested() async {
        guard CommandLine.arguments.contains("--imported"), !RevisionProbe.started else { return }
        RevisionProbe.started=true
        do {
            try await exerciseRevision()
            RevisionProbe.done=true
        } catch {
            print("Isolated procedure stopped",String(describing:type(of:error)),foreground,checking,canvas.ready)
            exit(1)
        }
    }

    private func exerciseRevision() async throws {
        func waitFor(_ label:String,_ ready:() -> Bool) async throws {
            for _ in 0..<130 {
                if ready() { return }
                try await Task.sleep(for:.milliseconds(50))
            }
            print("Missing",label,authorized,phase == .active,model.guide.foreground,model.busy)
            throw DriverError.notReady
        }
        try await waitFor("foreground") { available }
        func load(_ html:String) async throws {
            let copy=try WebGuideImportedPage.parse(Data(("<html><body>"+html+"</body></html>").utf8))
            pendingPages=[copy]
            pageKeys=["counts"]
            addReviewedPages()
            try await waitFor("reviewed private page") {
                available && page?.presentation == copy.presentation && canvas.ready && page.map(canvas.isShowing) == true
            }
        }
        func select(_ text:String) async throws {
            let sheet=try require(page)
            let target=try require(sheet.targets.first { $0.label == text })
            let length=demonstration.count
            try require(recording)
            await focus(target,on:sheet.presentation,event:canvas.unreviewedEvent)
            try require(demonstration.count == length+1,"WebKit must verify the selected target.")
        }
        try await load("<h2>Invoices</h2><a id='list'>View totals</a>")
        startRecording()
        try await select("View totals")
        try await select("View totals")
        recording=false
        reviewing=true
        procedureName="Check totals"
        await saveDemonstration()
        let original=try require(saved)
        try require(original.revision == "1" && original.steps.count == 2 && original.history.isEmpty)
        try require(original.replacingSteps(original.steps) == nil)
        try await load("<h2>Invoices</h2><button>Show all</button><a>View totals</a>")
        startRecording(replacing:original)
        let review=try require(reteaching)
        try await select("Show all")
        try await select("View totals")
        undoHighlight()
        try require(demonstration.count == 1)
        try await select("Invoices")
        try await select("View totals")
        let proposed=demonstration
        try require(proposed.map(\.role) == [.button,.heading,.link])
        recording=false
        reviewing=true
        try await waitFor("review") { available && reviewing && canvas.ready }
        let before=try await readTemplates()
        try require(before == [original])
        RevisionProbe.interrupt=true
        await revise(review,steps:proposed,checkOnly:false)
        try require(!RevisionProbe.interrupt && unconfirmedSave && demonstration == proposed)
        // The reply was lost. A lookup is allowed. Re-submitting must be inert.
        await revise(review,steps:proposed,checkOnly:false)
        await revise(review,steps:proposed,checkOnly:true)
        let expected=try require(original.replacingSteps(proposed))
        let final=try await readTemplates()
        try require(!unconfirmedSave && final == [expected] && templates == final)
        try require(expected.revision == "2" && expected.id == original.id && expected.history.first?.steps == original.steps)
        // An intervening edit, even as the user reads the conflict, must
        // neither overwrite a new procedure nor discard the recording.
        startRecording(replacing:expected)
        let secondReview=try require(reteaching)
        try await select("Invoices")
        try await select("Show all")
        let changed=demonstration
        recording=false
        reviewing=true
        let third=try await saveRevision(expected,steps:original.steps)
        await revise(secondReview,steps:changed,checkOnly:false)
        try require(revisionConflict?.candidate == third && demonstration == changed)
        let fourth=try await saveRevision(third,steps:proposed)
        await reviewCurrent(third,review:secondReview,steps:changed)
        try require(revisionConflict?.candidate == fourth && reteaching == secondReview)
        await reviewCurrent(fourth,review:secondReview,steps:changed)
        let checked=try require(reteaching)
        let untouched=try await readTemplates()
        try require(checked.procedure == fourth && untouched == [fourth] && demonstration == changed && !revisionLocked)
        await revise(checked,steps:changed,checkOnly:false)
        let fifth=try require(fourth.replacingSteps(changed))
        let complete=try await readTemplates()
        try require(fifth.revision == "5" && complete == [fifth] && templates == complete && !reviewing)
        print("WebKit verified private highlights, a lost response and two intervening revisions before an explicit save.")
    }
}
