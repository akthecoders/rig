import SwiftUI

private func simpleLesson(_ lesson:Record) -> Bool {
    let applicability = lesson.obj("applicability")
    return lesson.rows("steps").count == 1 && lesson.rows("parameters").count == 1 &&
        lesson.rows("parameters")[0].str("type") == "text" &&
        (applicability["requires"] as? [String])?.isEmpty == true &&
        (applicability["excludes"] as? [String])?.isEmpty == true
}

private func skillExpiry(_ lesson:Record) -> Date? {
    guard let ms = (lesson["expiresAt"] as? NSNumber)?.doubleValue, ms.isFinite else { return nil }
    return Date(timeIntervalSince1970:ms/1000)
}

// Text fields are view state. Restore the declared types before asking the
// daemon to validate the example, keeping absent observations absent.
struct SkillExample: Equatable {
    var kind = "", facts = ""
    var values = [String:String]()
    var controls = [String:String]()
    var outcomes = [String:String]()

    init() {}
    init(demonstration lesson:Record) {
        let demo = lesson.obj("demonstration")
        kind = demo.str("taskKind")
        facts = (demo["facts"] as? [String] ?? []).joined(separator:"\n")
        controls = demo["controls"] as? [String:String] ?? [:]
        outcomes = demo["observedOutcomes"] as? [String:String] ?? [:]
        for parameter in lesson.rows("parameters") {
            let key = parameter.str("name"), raw = demo.obj("values")[key]
            switch parameter.str("type") {
            case "boolean": values[key] = (raw as? Bool).map { String($0) }
            case "integer": values[key] = (raw as? Int).map { String($0) }
            default: values[key] = raw as? String
            }
        }
    }

    func input(_ lesson:Record, currentKind:String? = nil) -> Record? {
        let taskKind = currentKind ?? kind
        guard !taskKind.isEmpty else { return nil }
        var typed = Record()
        for parameter in lesson.rows("parameters") {
            let key = parameter.str("name")
            guard let value = values[key], !value.isEmpty else { continue }
            switch parameter.str("type") {
            case "boolean":
                guard let flag = Bool(value) else { return nil }
                typed[key] = flag
            case "integer":
                guard let number = Int(value) else { return nil }
                typed[key] = number
            default: typed[key] = value
            }
        }
        let labels = facts.split(whereSeparator:\.isNewline).map { $0.trimmingCharacters(in:.whitespaces) }
        var result:Record = ["taskKind":taskKind,"facts":labels,"values":typed,
                             "controls":controls.filter { !$0.value.isEmpty }]
        let observed = outcomes.filter { !$0.value.isEmpty }
        if !observed.isEmpty || lesson.obj("demonstration")["observedOutcomes"] != nil {
            result["observedOutcomes"] = observed
        }
        return result
    }
}

private struct SkillExampleFields: View {
    let lesson: Record
    @Binding var example: SkillExample
    var fixedKind = false
    var showControls = true
    private func entry(_ entries:Binding<[String:String]>, _ key:String) -> Binding<String> {
        Binding(get:{ entries.wrappedValue[key] ?? "" },set:{ entries.wrappedValue[key] = $0 })
    }
    var body: some View {
        if !fixedKind {
            Picker("Demonstrated task kind",selection:$example.kind) {
                ForEach(lesson.obj("applicability")["taskKinds"] as? [String] ?? [],id:\.self) { Text(verbatim:$0).tag($0) }
            }
        }
        TextField("Observed facts · one identifier per line",text:$example.facts,axis:.vertical).lineLimit(1...5)
        AdaptiveRows(rows:lesson.rows("parameters")) { parameter in
            let key = parameter.str("name")
            let value = entry($example.values,key)
            switch parameter.str("type") {
            case "boolean":
                Picker(key,selection:value) {
                    Text("Choose").tag("")
                    Text("Yes").tag("true")
                    Text("No").tag("false")
                }
            case "choice":
                Picker(key,selection:value) {
                    Text("Choose").tag("")
                    ForEach(parameter["choices"] as? [String] ?? [],id:\.self) { Text(verbatim:$0).tag($0) }
                }
            default:
                LabeledContent(key) {
                    TextField(parameter.str("type") == "integer" ? "Integer" : "Text",text:value)
                }
            }
        }
        if showControls {
            ForEach(Set(lesson.rows("steps").map { $0.str("control") }).sorted(),id:\.self) { key in
                Text(verbatim:key).bold()
                HStack {
                    TextField("Observed revision",text:entry($example.controls,key))
                    TextField("Outcome (optional)",text:entry($example.outcomes,key))
                }
            }
        }
    }
}

// Preserve the procedure structure and parameter bindings. A renamed control
// must carry an explicitly matching observation, never an inferred success.
struct SkillCorrection {
    struct Step: Identifiable {
        let id: Int
        let original: Record
        var action, instruction, control, revision, expected, observed, outcome: String
    }
    let original: Record
    var title, intent: String
    var steps: [Step]
    var example: SkillExample
    var renew = false
    var newExpiry = Date.now

    init(_ lesson:Record) {
        original = lesson
        title = lesson.str("title")
        intent = lesson.str("intent")
        let demo = SkillExample(demonstration:lesson)
        example = demo
        steps = lesson.rows("steps").enumerated().map { index, step in
            let key = step.str("control")
            return Step(id:index,original:step,action:step.str("action"),instruction:step.str("instruction"),
                        control:key,revision:step.str("controlRevision"),expected:step.str("expectedOutcome"),
                        observed:demo.controls[key] ?? "",outcome:demo.outcomes[key] ?? "")
        }
    }

    func candidate(now: Date = .now) -> Record? {
        let expiry = renew ? newExpiry : skillExpiry(original)
        guard expiry.map({ $0 > now }) ?? true, !steps.isEmpty,
              !title.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,
              !intent.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty else { return nil }
        var demo = example
        for step in steps {
            let old = step.original.str("control")
            demo.controls[old] = nil
            demo.outcomes[old] = nil
        }
        var instructions = [Record]()
        var expectations = [String:String]()
        for step in steps {
            let key = step.control
            guard ![key,step.revision,step.expected,step.instruction].contains(where:{
                $0.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty
            }), step.observed == step.revision, step.outcome.isEmpty || step.outcome == step.expected else { return nil }
            if let previous = expectations[key] {
                guard previous == step.expected, demo.controls[key] == step.observed,
                      demo.outcomes[key] == step.outcome else { return nil }
            } else {
                guard demo.controls[key] == nil, demo.outcomes[key] == nil else { return nil }
            }
            expectations[key] = step.expected
            demo.controls[key] = step.observed
            demo.outcomes[key] = step.outcome
            instructions.append(step.original.plus(["control":key,"controlRevision":step.revision,
                "expectedOutcome":step.expected,"action":step.action,"instruction":step.instruction]))
        }
        guard let input = demo.input(original), input.obj("values").count == original.rows("parameters").count else { return nil }
        var result = original.plus(["title":title,"intent":intent,"steps":instructions,"demonstration":input])
        if renew {
            guard let ms = Int(exactly:(newExpiry.timeIntervalSince1970*1000).rounded()) else { return nil }
            result["expiresAt"] = ms
        }
        return (result as NSDictionary).isEqual(to:original) ? nil : result
    }
}

private struct SkillStepFields: View {
    @Binding var step: SkillCorrection.Step
    var body: some View {
        Divider()
        Text("Step \(step.id + 1)").font(.headline)
        if let names = step.original["parameterNames"] as? [String], !names.isEmpty {
            Text(verbatim:"Uses " + names.joined(separator:", ")).font(.caption)
        }
        Picker("Guidance",selection:$step.action) {
            ForEach(["read","compare","record"],id:\.self) { Text($0.capitalized).tag($0) }
        }
        LabeledContent("Instruction") { TextField("Describe the step",text:$step.instruction,axis:.vertical) }
        LabeledContent("Control") {
            TextField("Identifier",text:$step.control).onChange(of:step.control) { _,_ in
                step.observed = ""
                step.outcome = ""
            }
        }
        Grid(alignment:.leading,horizontalSpacing:10,verticalSpacing:6) {
            GridRow {
                Text("Value")
                Text("Expected")
                Text("Demonstrated")
            }.font(.caption.bold())
            GridRow {
                Text("Revision")
                TextField("Required revision",text:$step.revision)
                TextField("Observed revision",text:$step.observed)
            }
            GridRow {
                Text("Result")
                TextField("Expected result",text:$step.expected)
                TextField("Observed result (optional)",text:$step.outcome)
            }
        }
        if step.observed != step.revision || (!step.outcome.isEmpty && step.outcome != step.expected) {
            Text("The demonstration must match the expected revision and any recorded result.").foregroundStyle(.orange)
        }
    }
}

private struct SkillCorrectionEditor: View {
    @State private var draft: SkillCorrection
    let save: (Record,String) -> Void
    let cancel: () -> Void
    @State private var reason = ""

    init(draft:SkillCorrection,save:@escaping (Record,String) -> Void,cancel:@escaping () -> Void) {
        _draft = State(initialValue:draft)
        self.save = save
        self.cancel = cancel
    }

    var body: some View {
        Panel {
            Text("Correct private guidance").font(.headline)
            Text("This saves a candidate. Approval needs separate examples. Nothing runs in a browser or changes the original demonstration.")
            LabeledContent("Title") { TextField("Skill title",text:$draft.title) }
            LabeledContent("Intent") { TextField("Intended outcome",text:$draft.intent,axis:.vertical) }
            if let expiry = skillExpiry(draft.original) {
                Text("Previous review expiry · \(expiry.formatted())").foregroundStyle(.secondary)
            }
            Toggle("Set a new review expiry",isOn:$draft.renew)
            if draft.renew {
                DatePicker("Review until",selection:$draft.newExpiry,displayedComponents:[.date,.hourAndMinute])
            }
            if let date = draft.renew ? draft.newExpiry : skillExpiry(draft.original), date <= Date.now {
                Text("Choose a future date and time before saving a renewal.").foregroundStyle(.orange)
            }
            Divider()
            Text("Demonstrated inputs").font(.headline)
            Text("Use the values from a completed example. The task scope and parameter bindings stay the same.")
            SkillExampleFields(lesson:draft.original,example:$draft.example,showControls:false)
            ForEach($draft.steps) { $step in SkillStepFields(step:$step) }
            Divider()
            TextField("Reason for correction or renewal",text:$reason,axis:.vertical)
            let valid = draft.candidate() != nil
            if !valid {
                Text("Make a change and complete the demonstration. Repeated controls need consistent revisions and results.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            HStack {
                Button("Save candidate correction") {
                    if let lesson = draft.candidate() { save(lesson,reason) }
                }.buttonStyle(.borderedProminent)
                    .disabled(!valid || reason.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                    .accessibilityIdentifier("rig.skills.correct")
                Button("Cancel",action:cancel)
            }
        }
    }
}

// These controls describe an example. No Guide grant, navigation or page
// observations are transferred to the skill editor.
struct FixtureSkillLesson {
    let parameters, steps: [Record]
    let kind: String
    let demo: Record
    let values: [String:String]

    init?(_ lesson:Record, corrected:Bool = false) {
        let scope = lesson.obj("applicability"), example = lesson.obj("demonstration")
        let bindings = lesson.rows("parameters"), instructions = lesson.rows("steps")
        guard scope["requires"] as? [String] == ["attached.fixture"],
              scope["excludes"] as? [String] == [], scope["taskKinds"] as? [String] == [example.str("taskKind")],
              example["facts"] as? [String] == ["attached.fixture"],
              let values = example["values"] as? [String:String],
              bindings.allSatisfy({ $0.str("type") == "choice" && $0["choices"] is [String] && values[$0.str("name")] != nil }),
              (1...4).contains(instructions.count),
              instructions.allSatisfy({ !$0.str("control").isEmpty && !$0.str("controlRevision").isEmpty &&
                  (corrected || ($0.str("action") == "read" && $0.str("control").hasPrefix("attached.") &&
                  $0.str("controlRevision") == "guide.v1")) }) else { return nil }
        parameters = bindings
        steps = instructions
        kind = example.str("taskKind")
        demo = example
        self.values = values
    }

    // Keep an exclusion and a changed control separate from the fresh
    // example. Each starts with precisely the reviewed demonstration.
    func cases(choices:[String:String], fact:String, excluded:String, control:String, changed:String) -> [Record]? {
        var fresh = demo
        if parameters.isEmpty {
            guard !fact.isEmpty, fact != "attached.fixture" else { return nil }
            fresh["facts"] = ["attached.fixture",fact]
        } else {
            guard choices != values, Set(choices.keys) == Set(values.keys), parameters.allSatisfy({ parameter in
                guard let selection = choices[parameter.str("name")], let options = parameter["choices"] as? [String] else { return false }
                return options.contains(selection)
            }) else { return nil }
            fresh["values"] = choices
        }
        guard !excluded.isEmpty, excluded != kind, !changed.isEmpty,
              let step = steps.first(where:{ $0.str("control") == control }),
              step.str("controlRevision") != changed else { return nil }
        let drift = demo.plus(["controls":demo.obj("controls").plus([control:changed])])
        return [["kind":"fresh","expected":"ready","input":fresh],
                ["kind":"negative","expected":"inactive","input":demo.plus(["taskKind":excluded])],
                ["kind":"drift","expected":"paused","input":drift]]
    }
}

private struct FixtureChoices: View {
    let fixture: FixtureSkillLesson
    @Binding var choices: [String:String]
    var body: some View {
        AdaptiveRows(rows:fixture.parameters) { parameter in
            let key = parameter.str("name")
            Picker(key,selection:Binding(get:{ choices[key] ?? "" },set:{ choices[key] = $0.isEmpty ? nil : $0 })) {
                Text("Choose a service").tag("")
                ForEach(parameter["choices"] as? [String] ?? [],id:\.self) { Text(verbatim:$0).tag($0) }
            }
        }
    }
}

private struct FixtureSkillReview: View {
    let fixture: FixtureSkillLesson
    let approve: ([Record]) -> Void
    @State private var choices = [String:String]()
    @State private var fact = ""
    @State private var excluded = ""
    @State private var target = ""
    @State private var changed = ""

    var body: some View {
        let cases = fixture.cases(choices:choices,fact:fact,excluded:excluded,control:target,changed:changed)
        Text("Supply three examples. Each keeps the demonstrated facts, inputs and results except for the values you change below. No browser actions will run.")
        if fixture.parameters.isEmpty {
            TextField("Fresh example · additional fact identifier",text:$fact)
        } else {
            Text("Fresh example · choose services, changing at least one demonstrated value.")
            FixtureChoices(fixture:fixture,choices:$choices)
        }
        TextField("Exclusion · incompatible task kind",text:$excluded)
        Picker("Changed control",selection:$target) {
            Text("Choose a step").tag("")
            ForEach(Set(fixture.steps.map { $0.str("control") }).sorted(),id:\.self) { Text(verbatim:$0).tag($0) }
        }
        TextField("Changed control revision",text:$changed)
        Button("Compare and approve this version") { if let cases { approve(cases) } }
            .disabled(cases == nil).accessibilityIdentifier("rig.skills.fixture.approve")
    }
}

// Other typed procedures can include integers, booleans or their own facts.
// Supply all three examples independently for the new revision.
private struct SkillExampleReview: View {
    let lesson: Record
    let approve: ([Record]) -> Void
    @State private var fresh: SkillExample
    @State private var excluded: SkillExample
    @State private var drift: SkillExample

    init(lesson:Record, approve:@escaping ([Record]) -> Void) {
        self.lesson = lesson
        self.approve = approve
        let demo = SkillExample(demonstration:lesson)
        var transfer = demo, negative = demo
        transfer.values = [:]
        negative.kind = ""
        _fresh = State(initialValue:transfer)
        _excluded = State(initialValue:negative)
        _drift = State(initialValue:demo)
    }
    private var cases: [Record]? {
        let demo = SkillExample(demonstration:lesson)
        guard let transfer = fresh.input(lesson), let negative = excluded.input(lesson),
              let changed = drift.input(lesson),
              transfer.obj("values").count == lesson.rows("parameters").count,
              lesson.rows("parameters").isEmpty ? (fresh.facts != demo.facts || fresh.kind != demo.kind) : fresh.values != demo.values,
              demo.controls != drift.controls || demo.outcomes != drift.outcomes else { return nil }
        return [["kind":"fresh","expected":"ready","input":transfer],
                ["kind":"negative","expected":"inactive","input":negative],
                ["kind":"drift","expected":"paused","input":changed]]
    }
    var body: some View {
        Text("Start from the candidate demonstration. Change each example as indicated.").foregroundStyle(.secondary)
        Text("Fresh example").bold()
        Text(lesson.rows("parameters").isEmpty ? "Supply a different eligible task kind or fact." : "Change at least one parameter value.")
        SkillExampleFields(lesson:lesson,example:$fresh)
        Divider()
        Text("Exclusion").bold()
        TextField("Incompatible task kind",text:$excluded.kind)
        SkillExampleFields(lesson:lesson,example:$excluded,fixedKind:true)
        Divider()
        Text("Drift").bold()
        Text("Remove or change a control revision, or enter an unexpected result.")
        SkillExampleFields(lesson:lesson,example:$drift)
        Button("Compare and approve this version") { if let cases { approve(cases) } }
            .disabled(cases == nil)
    }
}

// Semantic controls and observations are entered by the engineer. These private
// records stay in the daemon. Skill use requests guidance only.
struct AdaptiveSkillsView: View {
    let c: AdaptiveClient
    @State private var skills = [Record]()
    @State private var demonstrations = [Record]()
    @State private var copied: Record = [:]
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
    @State private var correcting = false
    @State private var transfer = ""
    @State private var excluded = ""
    @State private var changed = ""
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
        let list = try await c.call("skill.list",task:true)
        skills = list.rows("items").filter { $0["withdrawn"] as? Bool != true }
        demonstrations = list.rows("demonstrations").filter {
            UUID(uuidString:$0.str("templateId")) != nil && !$0.str("revision").isEmpty &&
                FixtureSkillLesson($0.obj("lesson"))?.kind == c.model.kind
        }
        if !copied.isEmpty, !demonstrations.contains(where:{ ($0 as NSDictionary).isEqual(to:copied) }) {
            copied = [:]
            c.message = "The saved demonstration changed or was removed. Select a current version."
        }
    }
    private func select(_ s:Record) {
        copied = [:]
        selected = s["withdrawn"] as? Bool == true ? [:] : s
        selection = UUID(); correcting = false; transfer = ""; excluded = ""; changed = ""
        control = ""; version = ""; expected = ""; example = ""
        title = lesson.str("title"); intent = lesson.str("intent"); instruction = step.str("instruction")
    }
    private func saveCopy() {
        let shown = copied
        guard !shown.isEmpty, selected.isEmpty, !correcting else { return }
        c.perform {
            try await reload()
            guard (shown as NSDictionary).isEqual(to:copied), selected.isEmpty else { return }
            let source = ["templateId":shown.str("templateId"),"revision":shown.str("revision")]
            let fields:Record = ["lesson":shown.obj("lesson"),"demonstration":source,"expectedTaskRevision":c.revision]
            let result = try await c.call("skill.teach",fields,task:true)
            select(result)
            try await reload()
        }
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
    var body: some View {
        HStack {
            Menu("Saved skills") {
                AdaptiveRows(rows:skills) { s in Button(menuLabel(s)) { c.perform { select(try await c.call("skill.get",["skillId":s.str("skillId")],task:true)) } } }
            }.disabled(skills.isEmpty)
            Button("Teach a skill") { select([:]) }.panelVoiceControl(.teach)
            if !demonstrations.isEmpty {
                Menu("Saved demonstrations") {
                    AdaptiveRows(rows:demonstrations) { row in
                        Button(row.obj("lesson").str("title")+" · revision "+row.str("revision")) {
                            select([:])
                            copied = row
                        }
                    }
                }.accessibilityIdentifier("rig.skills.fixture.select")
            }
            Spacer()
            Button("Refresh") { c.perform {
                try await reload()
                if !selected.isEmpty { select(try await c.call("skill.get",["skillId":selected.str("skillId")],task:true)) }
            } }.panelVoiceControl(.refresh)
        }.disabled(correcting)
        if !copied.isEmpty {
            Panel {
                Text("Copy a reviewed fixture demonstration").font(.headline)
                Text("This creates a private skill draft for this project. Changes to the original will not update the copy. Approve examples separately before use.")
                procedure(copied,approved:false,source:true)
                HStack {
                    Button("Save as private skill draft") { saveCopy() }
                        .buttonStyle(.borderedProminent).accessibilityIdentifier("rig.skills.fixture.copy")
                    Button("Cancel") { select([:]) }
                }
            }
        } else if selected.isEmpty {
            editor
        } else if correcting {
            SkillCorrectionEditor(draft:SkillCorrection(lesson),save:{ candidate, reason in
                save("correct",["reason":reason,"lesson":candidate])
            },cancel:{ select(selected) }).id(selection)
        } else { detail }
        Color.clear.frame(height:0).onAppear { c.perform { try await reload() } }
            .confirmationDialog("Withdraw this private skill?",isPresented:$withdrawing) {
                Button("Withdraw skill",role:.destructive) { save("withdraw",[:]) }
            } message: { Text(verbatim:PanelConfirmation.withdrawSkill.message) }
            .panelConfirmation(.withdrawSkill,open:withdrawing,client:c)
    }
    private var editor:some View {
        Panel {
            Text("Record a demonstrated step").font(.headline)
            TextField("Skill title",text:$title)
            TextField("Intended outcome",text:$intent)
            Picker("Action",selection:$action) { ForEach(["read","compare","record"],id:\.self) { Text($0.capitalized).tag($0) } }
            LabeledContent("Demonstrated task kind",value:c.model.kind)
            HStack { TextField("Control identifier",text:$control); TextField("Observed control revision",text:$version) }
            TextField("Expected result identifier",text:$expected)
            TextField("Demonstrated subject",text:$example)
            TextField("Step instruction",text:$instruction,axis:.vertical)
            Button("Save candidate skill") { save("teach",["lesson":freshLesson]) }.buttonStyle(.borderedProminent)
                .disabled([title,intent,instruction,control,version,expected,example].contains { $0.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty })
        }
    }
    private func procedure(_ version:Record, approved:Bool, source:Bool = false) -> some View {
        let value = version.obj("lesson"), conditions = value.obj("applicability")
        let demo = SkillExample(demonstration:value)
        let heading = source ? "Saved demonstration · Revision " : (approved ? "Approved revision " : "Candidate awaiting review · Revision ")
        return VStack(alignment:.leading,spacing:6) {
            Text(heading+version.str("revision")).font(.caption.bold())
            Text(verbatim:value.str("title")).font(.title3.bold())
            Text(verbatim:value.str("intent"))
            if !version.str("reason").isEmpty { Text(verbatim:"Correction · "+version.str("reason")).bold() }
            if let expiry = skillExpiry(value) { Text("Review expiry · \(expiry.formatted())") }
            Text("Task kinds · "+((conditions["taskKinds"] as? [String]) ?? []).joined(separator:", ")).font(.callout)
            if let required = conditions["requires"] as? [String], !required.isEmpty { Text("Requires · "+required.joined(separator:", ")) }
            if let excluded = conditions["excludes"] as? [String], !excluded.isEmpty { Text("Excludes · "+excluded.joined(separator:", ")) }
            Text(verbatim:"Demonstration · " + demo.kind + (demo.facts.isEmpty ? "" : " · " + demo.facts.replacingOccurrences(of:"\n",with:", ")))
                .font(.callout)
            AdaptiveRows(rows:value.rows("steps")) { s in
                let control = s.str("control")
                Text(verbatim:s.str("action").capitalized+" · "+s.str("instruction")).bold()
                Text(verbatim:control+" @ "+s.str("controlRevision")+" → "+s.str("expectedOutcome")).font(.callout)
                Text(verbatim:"Observed · " + (demo.controls[control] ?? "missing") + " → " + (demo.outcomes[control] ?? "no result recorded"))
                    .font(.callout)
                if let keys = s["parameterNames"] as? [String] {
                    ForEach(keys,id:\.self) { key in
                        Text(verbatim:"Demonstrated "+key+" · "+(demo.values[key] ?? "")).font(.callout)
                    }
                }
            }
        }
    }
    private var detail:some View {
        VStack(alignment:.leading,spacing:13) {
            Panel {
                procedure(selected.obj("candidate"),approved:approved?.str("revision") == selected.obj("candidate").str("revision"))
                Text("Private guidance only. Approval compares supplied examples. It grants no browser control or file access.")
                    .font(.callout).foregroundStyle(.secondary)
                HStack {
                    Button("Propose correction or renewal") { correcting = true }
                    Button("Withdraw",role:.destructive) { withdrawing = true }
                }
            }
            if !selected.str("reviewDigest").isEmpty {
                let now = Date.now, expiry = skillExpiry(lesson)
                TimelineView(.explicit([now]+[expiry].compactMap { $0 }.filter { $0 > now })) { tick in
                    if let expiry, tick.date >= expiry {
                        Text("This candidate expired. Propose a renewal and review it before use.")
                    } else { candidateReview }
                }
            }
            if let approved {
                Panel {
                    if approved.str("revision") != selected.obj("candidate").str("revision") {
                        Text("Only the earlier approved revision is available while the correction awaits review.")
                        procedure(approved,approved:true)
                        Divider()
                    }
                    ApprovedGuidance(c:c,skillId:selected.str("skillId"),revision:approved.str("revision"),lesson:approved.obj("lesson"))
                        .id(selection)
                }
            }
        }
    }
    private var candidateReview: some View {
        Panel {
            Text("Compare supplied examples").font(.headline)
            if simpleLesson(lesson) {
                let key = lesson.rows("parameters").first?.str("name") ?? ""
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
                    approve(cases)
                }.disabled([transfer,excluded,changed].contains { $0.isEmpty } ||
                    transfer == lesson.obj("demonstration").obj("values").str(key) ||
                    changed == step.str("controlRevision") ||
                    (lesson.obj("applicability")["taskKinds"] as? [String])?.contains(excluded) == true)
            } else if let fixture = FixtureSkillLesson(lesson,corrected:true) {
                FixtureSkillReview(fixture:fixture,approve:approve).id(selection)
            } else {
                SkillExampleReview(lesson:lesson,approve:approve).id(selection)
            }
        }
    }
    private func approve(_ cases:[Record]) {
        guard !selected.str("reviewDigest").isEmpty, !correcting,
              skillExpiry(lesson).map({ $0 > Date.now }) ?? true else { return }
        save("review",["reviewDigest":selected.str("reviewDigest"),"cases":cases])
    }
}

// Inputs here belong only to the reviewed version and this task. Never seed
// current observations from a demonstration or a correction's review form.
private struct ApprovedGuidance: View {
    private struct Observations: Equatable {
        var attached = false
        var services = [String:String]()
        var revisions = [String:String]()
        var outcomes = [String:String]()

        var input: Record {
            ["facts":attached ? ["attached.fixture"] : [],"values":services,
             "controls":revisions.filter { !$0.value.isEmpty },
             "observedOutcomes":outcomes.filter { !$0.value.isEmpty }]
        }
    }
    let c: AdaptiveClient
    let skillId, revision: String
    let lesson: Record
    @State private var subject = ""
    @State private var observed = ""
    @State private var outcome = ""
    @State private var current = SkillExample()
    @State private var use: Record = [:]
    @State private var observations = Observations()

    private var expiry: Date? { skillExpiry(lesson) }
    private func check() {
        use = [:]
        var input: Record
        if simpleLesson(lesson) {
            let control = lesson.rows("steps")[0].str("control"), key = lesson.rows("parameters")[0].str("name")
            input = ["facts":[],"values":[key:subject],"controls":[control:observed]]
            if !outcome.isEmpty { input["observedOutcomes"] = [control:outcome] }
        } else if FixtureSkillLesson(lesson,corrected:true) != nil {
            input = observations.input
        } else {
            guard let typed = current.input(lesson,currentKind:c.model.kind) else {
                c.message = "Check the current task observations and numeric values."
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
                Text("This review has expired. Propose a future expiry and approve the renewed candidate before requesting guidance.")
            } else if (lesson.obj("applicability")["taskKinds"] as? [String])?.contains(c.model.kind) != true {
                Text("The approved procedure does not cover this task kind.")
            } else {
                VStack(alignment:.leading,spacing:8) {
                    Text("Check approved guidance · Revision "+revision).font(.headline)
                    LabeledContent("Current task kind",value:c.model.kind)
                    if simpleLesson(lesson) {
                        TextField("Subject",text:$subject)
                        TextField("Observed control revision",text:$observed)
                        TextField("Observed outcome (optional)",text:$outcome)
                    } else if let fixture = FixtureSkillLesson(lesson,corrected:true) {
                        Text("Enter current observations. A missing control or changed result pauses guidance.")
                        Toggle("I observed the attached fixture",isOn:$observations.attached)
                        FixtureChoices(fixture:fixture,choices:$observations.services)
                        ForEach(Set(fixture.steps.map { $0.str("control") }).sorted(),id:\.self) { key in
                            Text(verbatim:key).bold()
                            HStack {
                                TextField("Observed revision",text:Binding(get:{ observations.revisions[key] ?? "" },
                                                                          set:{ observations.revisions[key] = $0 }))
                                TextField("Outcome (optional)",text:Binding(get:{ observations.outcomes[key] ?? "" },
                                                                           set:{ observations.outcomes[key] = $0 }))
                            }
                        }
                    } else {
                        Text("Supply current observations. Missing controls or changed results pause guidance.")
                        SkillExampleFields(lesson:lesson,example:$current,fixedKind:true)
                    }
                    Button("Check applicability",action:check)
                        .disabled(simpleLesson(lesson) && (subject.isEmpty || observed.isEmpty))
                    if !use.isEmpty {
                        Text(verbatim:use.str("status").capitalized).bold()
                        ForEach(use["reasons"] as? [String] ?? [],id:\.self) { Text(verbatim:$0) }
                        AdaptiveRows(rows:use.rows("steps")) { s in
                            Text(verbatim:s.str("action").capitalized + " · " + s.str("instruction"))
                            ForEach(s.obj("parameters").keys.sorted(),id:\.self) { key in
                                let value = s.obj("parameters")[key]
                                let boolean = lesson.rows("parameters").contains { $0.str("name") == key && $0.str("type") == "boolean" }
                                let label = boolean ? (value as? Bool).map { String($0) } : value.map { String(describing:$0) }
                                Text(verbatim:key+" · "+(label ?? "")).font(.callout)
                            }
                        }
                    }
                }.onChange(of:[subject,observed,outcome]) { _,_ in use = [:] }
                    .onChange(of:current) { _,_ in use = [:] }
                    .onChange(of:observations) { _,_ in use = [:] }
            }
        }
    }
}
