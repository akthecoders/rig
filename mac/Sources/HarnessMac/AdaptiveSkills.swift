import SwiftUI

// Semantic controls and observations are entered by the engineer. These private
// records stay in the daemon. Skill use requests guidance only.
struct AdaptiveSkillsView: View {
    let c: AdaptiveClient
    @State private var skills = [Record]()
    @State private var selected: Record = [:]
    @State private var use: Record = [:]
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
    private var simple: Bool {
        lesson.rows("steps").count == 1 && lesson.rows("parameters").count == 1 &&
        lesson.rows("parameters")[0].str("type") == "text" &&
        (lesson.obj("applicability")["requires"] as? [String] ?? []).isEmpty
    }
    private func reload() async throws {
        skills = try await c.call("skill.list",task:true).rows("items").filter { $0["withdrawn"] as? Bool != true }
    }
    private func select(_ s:Record) {
        selected = s; use = [:]; correcting = false; transfer = ""; excluded = ""; changed = ""; raw = ""; reason = ""
        title = lesson.str("title"); intent = lesson.str("intent"); instruction = step.str("instruction")
    }
    private func save(_ op:String,_ extra:Record) {
        var fields = extra.plus(["expectedTaskRevision":c.revision])
        if !selected.isEmpty { fields["expectedRevision"] = selected.str("revision"); fields["skillId"] = selected.str("skillId") }
        c.perform {
            let result = try await c.call("skill."+op,fields,task:true)
            select(result["withdrawn"] as? Bool == true ? [:] : result)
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
                AdaptiveRows(rows:skills) { s in Button(s.str("title")) { c.perform { select(try await c.call("skill.get",["skillId":s.str("skillId")],task:true)) } } }
            }.disabled(skills.isEmpty)
            Button("Teach a skill") { select([:]); control = ""; version = ""; expected = ""; example = "" }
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
    private var detail:some View {
        VStack(alignment:.leading,spacing:13) {
            Panel {
                Text(verbatim:lesson.str("title")).font(.title3.bold())
                Text(verbatim:lesson.str("intent"))
                Text("Candidate "+selected.obj("candidate").str("revision")+" · Active "+selected.str("activeRevision","none")).font(.caption)
                AdaptiveRows(rows:lesson.rows("steps")) { s in
                    Text(verbatim:s.str("action").capitalized+" · "+s.str("instruction")).bold()
                    Text(verbatim:s.str("control")+" @ "+s.str("controlRevision")+" → "+s.str("expectedOutcome")).font(.callout)
                }
                HStack { Button("Propose correction") { correcting = true }; Button("Withdraw",role:.destructive) { withdrawing = true } }
            }
            if !selected.str("reviewDigest").isEmpty {
                Panel {
                    Text("Compare supplied examples").font(.headline)
                    if simple {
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
            if !selected.str("activeRevision").isEmpty && selected.str("activeRevision") == selected.obj("candidate").str("revision") {
                Panel {
                    Text("Request guidance").font(.headline)
                    if simple {
                        LabeledContent("Current task kind",value:c.model.kind); TextField("Subject",text:$transfer); TextField("Observed control revision",text:$changed)
                    } else { TextField("Current typed inputs (JSON object)",text:$raw,axis:.vertical).lineLimit(3...12) }
                    Button("Check applicability") { c.perform {
                        var current = sample(transfer)
                        current.removeValue(forKey:"observedOutcomes")
                        current["controls"] = [step.str("control"):changed]
                        if !simple {
                            guard let typed = try json(raw) as? Record else { throw RequestError(code:"INVALID_REQUEST",reason:"Enter a typed input object.") }
                            current = typed
                        }
                        current["taskKind"] = c.model.kind
                        let input = current
                        use = try await c.call("skill.use",["skillId":selected.str("skillId"),"revision":selected.str("activeRevision"),
                                                          "expectedTaskRevision":c.revision,"input":input],task:true)
                    } }
                    if !use.isEmpty {
                        Text(verbatim:use.str("status").capitalized).bold()
                        ForEach(use["reasons"] as? [String] ?? [],id:\.self) { Text(verbatim:$0) }
                        AdaptiveRows(rows:use.rows("steps")) { s in Text(verbatim:s.str("instruction")) }
                    }
                }
            }
        }
    }
}
