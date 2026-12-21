import SwiftUI

private func simpleLesson(_ lesson:Record) -> Bool {
    let applicability = lesson.obj("applicability")
    return lesson.rows("steps").count == 1 && lesson.rows("parameters").count == 1 &&
        lesson.rows("parameters")[0].str("type") == "text" &&
        (applicability["requires"] as? [String])?.isEmpty == true &&
        (applicability["excludes"] as? [String])?.isEmpty == true
}

// Semantic controls and observations are entered by the engineer. These private
// records stay in the daemon. Skill use requests guidance only.
struct AdaptiveSkillsView: View {
    let c: AdaptiveClient
    @State private var skills = [Record]()
    @State private var selected: Record = [:]
    @State private var selection = UUID()
    @State private var title = ""
    @State private var intent = ""
    @State private var control = ""
    @State private var version = ""
    @State private var expected = ""
    @State private var instruction = ""
    @State private var example = ""
    @State private var action = "read"
    @State private var reason = ""
    @State private var correcting = false
    @State private var transfer = ""
    @State private var excluded = ""
    @State private var changed = ""
    @State private var raw = ""
    @State private var withdrawing = false

    private var lesson: Record { selected.obj("candidate").obj("lesson") }
    private var step: Record { lesson.rows("steps").first ?? [:] }
    private var approved: Record? {
        let revision = selected.str("activeRevision")
        guard !revision.isEmpty, selected.str("reviewDigest").isEmpty || !selected.obj("previous").isEmpty,
              selected.obj("review").str("revision") == revision, selected["withdrawn"] as? Bool == false else { return nil }
        let version = selected.obj("candidate").str("revision") == revision ? selected.obj("candidate") : selected.obj("previous")
        return version.str("revision") == revision && !version.obj("lesson").isEmpty ? version : nil
    }
    private func menuLabel(_ row:Record) -> String {
        let candidate = row.str("candidateRevision"), active = row.str("activeRevision")
        let title = row.str("title")
        if active.isEmpty { return "Draft "+candidate+" · "+title }
        let label = "Approved "+active+" · "+row.str("activeTitle",title)
        return candidate == active ? label : "Candidate "+candidate+" · "+title+" / "+label
    }
    private func reload() async throws {
        skills = try await c.call("skill.list",task:true).rows("items").filter { $0["withdrawn"] as? Bool != true }
    }
    private func select(_ s:Record) {
        selected = s["withdrawn"] as? Bool == true ? [:] : s
        selection = UUID(); correcting = false; transfer = ""; excluded = ""; changed = ""; raw = ""; reason = ""
        control = ""; version = ""; expected = ""; example = ""
        title = lesson.str("title"); intent = lesson.str("intent"); instruction = step.str("instruction")
    }
    private func save(_ op:String,_ extra:Record) {
        var fields = extra.plus(["expectedTaskRevision":c.revision])
        if !selected.isEmpty { fields["expectedRevision"] = selected.str("revision"); fields["skillId"] = selected.str("skillId") }
        c.perform {
            let result = try await c.call("skill."+op,fields,task:true)
            select(result)
            try await reload()
        }
    }
    private var freshLesson: Record {
        let demo:Record = ["taskKind":c.model.kind,"facts":[],"values":["subject":example],"controls":[control:version],"observedOutcomes":[control:expected]]
        let taught:Record = ["action":action,"instruction":instruction,"parameterNames":["subject"],"expectedOutcome":expected,"controlRevision":version,"control":control]
        return ["title":title,"intent":intent,"parameters":[["name":"subject","type":"text"]],
                "applicability":["taskKinds":[c.model.kind],"requires":[],"excludes":[]],"steps":[taught],"demonstration":demo]
    }
    private func sample(_ text:String) -> Record {
        let demo = lesson.obj("demonstration"), key = lesson.rows("parameters").first?.str("name") ?? ""
        return demo.plus(["values":demo.obj("values").plus([key:text])])
    }
    private func json(_ s:String) throws -> Any {
        try JSONSerialization.jsonObject(with:Data(s.utf8))
    }
    var body: some View {
        HStack {
            Menu("Saved skills") {
                AdaptiveRows(rows:skills) { s in Button(menuLabel(s)) { c.perform { select(try await c.call("skill.get",["skillId":s.str("skillId")],task:true)) } } }
            }.disabled(skills.isEmpty)
            Button("Teach a skill") { select([:]) }
            Spacer()
            Button("Refresh") { c.perform {
                try await reload()
                if !selected.isEmpty { select(try await c.call("skill.get",["skillId":selected.str("skillId")],task:true)) }
            } }
        }
        if selected.isEmpty || correcting { editor } else { detail }
        Color.clear.frame(height:0).onAppear { c.perform { try await reload() } }
            .confirmationDialog("Withdraw this private skill?",isPresented:$withdrawing) {
                Button("Withdraw skill",role:.destructive) { save("withdraw",[:]) }
            }
    }
    private var editor:some View {
        Panel {
            Text(correcting ? "Correct this skill" : "Record a demonstrated step").font(.headline)
            TextField("Skill title",text:$title)
            TextField("Intended outcome",text:$intent)
            if !correcting {
                Picker("Action",selection:$action) { ForEach(["read","compare","record"],id:\.self) { Text($0.capitalized).tag($0) } }
                LabeledContent("Demonstrated task kind",value:c.model.kind)
                HStack { TextField("Control identifier",text:$control); TextField("Observed control revision",text:$version) }
                TextField("Expected result identifier",text:$expected)
                TextField("Demonstrated subject",text:$example)
            }
            TextField(correcting ? "First step instruction" : "Step instruction",text:$instruction,axis:.vertical)
            if correcting { TextField("Reason for correction",text:$reason,axis:.vertical) }
            HStack {
                Button(correcting ? "Save candidate correction" : "Save candidate skill") {
                    if correcting {
                        var steps = lesson.rows("steps")
                        guard !steps.isEmpty else { return }
                        steps[0]["instruction"] = instruction
                        save("correct",["reason":reason,"lesson":lesson.plus(["title":title,"intent":intent,"steps":steps])])
                    } else { save("teach",["lesson":freshLesson]) }
                }.buttonStyle(.borderedProminent)
                .disabled((correcting ? [title,intent,instruction,reason] : [title,intent,instruction,control,version,expected,example]).contains { $0.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty })
                if correcting { Button("Cancel") { select(selected) } }
            }
        }
    }
    private func procedure(_ version:Record, approved:Bool) -> some View {
        let value = version.obj("lesson"), conditions = value.obj("applicability")
        return VStack(alignment:.leading,spacing:6) {
            Text((approved ? "Approved revision " : "Candidate awaiting review · Revision ")+version.str("revision")).font(.caption.bold())
            Text(verbatim:value.str("title")).font(.title3.bold())
            Text(verbatim:value.str("intent"))
            Text("Task kinds · "+((conditions["taskKinds"] as? [String]) ?? []).joined(separator:", ")).font(.callout)
            if let required = conditions["requires"] as? [String], !required.isEmpty { Text("Requires · "+required.joined(separator:", ")) }
            if let excluded = conditions["excludes"] as? [String], !excluded.isEmpty { Text("Excludes · "+excluded.joined(separator:", ")) }
            AdaptiveRows(rows:value.rows("steps")) { s in
                Text(verbatim:s.str("action").capitalized+" · "+s.str("instruction")).bold()
                Text(verbatim:s.str("control")+" @ "+s.str("controlRevision")+" → "+s.str("expectedOutcome")).font(.callout)
            }
        }
    }
    private var detail:some View {
        VStack(alignment:.leading,spacing:13) {
            Panel {
                procedure(selected.obj("candidate"),approved:approved?.str("revision") == selected.obj("candidate").str("revision"))
                HStack { Button("Propose correction") { correcting = true }; Button("Withdraw",role:.destructive) { withdrawing = true } }
            }
            if !selected.str("reviewDigest").isEmpty {
                Panel {
                    Text("Compare supplied examples").font(.headline)
                    if simpleLesson(lesson) {
                        TextField("Unfamiliar subject for a transfer test",text:$transfer)
                        TextField("Incompatible task kind",text:$excluded)
                        TextField("Changed control revision",text:$changed)
                        Button("Compare and approve this version") {
                            let fresh = sample(transfer)
                            let cases:[Record] = [
                                ["kind":"fresh","expected":"ready","input":fresh],
                                ["kind":"negative","expected":"inactive","input":fresh.plus(["taskKind":excluded])],
                                ["kind":"drift","expected":"paused","input":fresh.plus(["controls":[step.str("control"):changed]])]
                            ]
                            save("review",["reviewDigest":selected.str("reviewDigest"),"cases":cases])
                        }.disabled([transfer,excluded,changed].contains { $0.isEmpty })
                    } else {
                        Text("Supply the transfer, exclusion and drift examples for this procedure.").foregroundStyle(.secondary)
                        TextField("Review cases (JSON array)",text:$raw,axis:.vertical).lineLimit(3...12)
                        Button("Compare and approve this version") {
                            do { save("review",["reviewDigest":selected.str("reviewDigest"),"cases":try json(raw)]) }
                            catch { c.message = "Enter a valid JSON array of review cases." }
                        }
                    }
                }
            }
            if let approved {
                Panel {
                    if approved.str("revision") != selected.obj("candidate").str("revision") {
                        procedure(approved,approved:true)
                        Divider()
                    }
                    ApprovedGuidance(c:c,skillId:selected.str("skillId"),revision:approved.str("revision"),lesson:approved.obj("lesson"))
                        .id(selection)
                }
            }
        }
    }
}

// Inputs here belong only to the reviewed version and this task. Never seed
// current observations from a demonstration or a correction's review form.
private struct ApprovedGuidance: View {
    let c: AdaptiveClient
    let skillId, revision: String
    let lesson: Record
    @State private var subject = ""
    @State private var observed = ""
    @State private var outcome = ""
    @State private var raw = ""
    @State private var use: Record = [:]

    private var expiry: Date? {
        guard let ms = lesson["expiresAt"] as? Double, ms.isFinite else { return nil }
        return Date(timeIntervalSince1970:ms/1000)
    }
    private func check() {
        use = [:]
        var input: Record
        if simpleLesson(lesson) {
            let control = lesson.rows("steps")[0].str("control"), key = lesson.rows("parameters")[0].str("name")
            input = ["facts":[],"values":[key:subject],"controls":[control:observed]]
            if !outcome.isEmpty { input["observedOutcomes"] = [control:outcome] }
        } else {
            guard let typed = try? JSONSerialization.jsonObject(with:Data(raw.utf8)) as? Record else {
                c.message = "Enter the current observations as a JSON object."
                return
            }
            input = typed
        }
        input["taskKind"] = c.model.kind
        let fields:Record = ["skillId":skillId,"revision":revision,"expectedTaskRevision":c.revision,"input":input]
        c.perform {
            let result = try await c.call("skill.use",fields,task:true)
            guard result.str("mode") == "guidance_only", result.str("skillId") == skillId,
                  result.str("revision") == revision, result.str("taskId") == c.model.work.str("taskId"),
                  result.str("taskRevision") == c.revision else { throw BridgeError.failed }
            use = result
        }
    }
    var body: some View {
        let now = Date.now
        TimelineView(.explicit([now]+[expiry].compactMap { $0 }.filter { $0 > now })) { tick in
            if let expiry, tick.date >= expiry {
                Text("This review has expired. Review a current version before requesting guidance.")
            } else if (lesson.obj("applicability")["taskKinds"] as? [String])?.contains(c.model.kind) != true {
                Text("The approved procedure does not cover this task kind.")
            } else {
                VStack(alignment:.leading,spacing:8) {
                    Text("Check approved revision "+revision).font(.headline)
                    LabeledContent("Current task kind",value:c.model.kind)
                    if simpleLesson(lesson) {
                        TextField("Subject",text:$subject)
                        TextField("Observed control revision",text:$observed)
                        TextField("Observed outcome (optional)",text:$outcome)
                    } else {
                        TextField("Current facts, values and controls (JSON object)",text:$raw,axis:.vertical).lineLimit(3...12)
                    }
                    Button("Check applicability",action:check)
                        .disabled(simpleLesson(lesson) ? subject.isEmpty || observed.isEmpty : raw.isEmpty)
                    if !use.isEmpty {
                        Text(verbatim:use.str("status").capitalized).bold()
                        ForEach(use["reasons"] as? [String] ?? [],id:\.self) { Text(verbatim:$0) }
                        AdaptiveRows(rows:use.rows("steps")) { s in Text(verbatim:s.str("instruction")) }
                    }
                }.onChange(of:[subject,observed,outcome,raw]) { _,_ in use = [:] }
            }
        }
    }
}
