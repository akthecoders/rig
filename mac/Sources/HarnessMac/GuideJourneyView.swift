import SwiftUI

struct GuideJourneyView: View {
    @Bindable var session:GuideJourneySession
    let access:GuideJourneySession.Access
    let dismiss:@MainActor () -> Void
    @State private var explore = false
    @State private var reviewingPrefix:UUID?

    var body:some View {
        VStack(alignment:.leading,spacing:12) {
            HStack {
                Label(session.policy == nil ? "Local site · Read-only session" : "Approved HTTPS · Read-only session",
                      systemImage:"lock.shield").font(.headline)
                Spacer()
                Button(session.busy ? "Stop and close" : "End session",action:dismiss)
                    .accessibilityIdentifier("rig.journey.end")
            }
            if let policy = session.policy {
                Text(verbatim:policy.origin).font(.callout.monospaced())
                Text("Grant expires \(policy.expiry,style:.time) · Up to \(session.remaining) more GETs in this session")
                    .font(.callout).foregroundStyle(.secondary)
            } else if let site = session.startingAddress {
                Text(verbatim:site.journeyOrigin+" · \(session.remaining) GETs remaining")
                    .font(.callout.monospaced()).foregroundStyle(.secondary)
            }
            if session.reviewingHistory, let latest = session.baseline, let version = session.replayVersion {
                Text(verbatim:"Reviewing v"+version.revision+" · Current procedure is "+latest.title)
                    .font(.callout)
            }
            if !session.notice.isEmpty {
                Text(verbatim:session.notice).accessibilityAddTraits(.updatesFrequently)
            }
            ScrollView {
                VStack(alignment:.leading,spacing:12) {
                    if !session.validGrant {
                        Text("Approval expired. Closing the site.")
                    } else if session.busy {
                        ProgressView(session.automatic ? "Checking step \(session.visits.count+1)…" : "Checking the reviewed request…")
                        Text("Stopping cancels pending reads. Requests already received by the server and submitted saves cannot be recalled.")
                    } else if let review = session.pending {
                        consent(review)
                    } else if let page = session.page, reviewingPrefix == page.presentation, session.canReviewPrefix {
                        prefixReview(page)
                    } else {
                        switch session.phase {
                        case .setup: setup
                        case .remove:
                            if let selected = session.baseline { removal(selected) }
                        case .walking:
                            if let page = session.page { current(page) }
                        case .finished: summary
                        case .promote: promotion
                        case .drift:
                            if let page = session.page { drift(page) }
                        case .ended:
                            Text("Page data and addresses cleared. End this session to return to imported pages.")
                        }
                        if session.phase != .promote, let prior = session.prior {
                            Panel {
                                DisclosureGroup("Earlier successful walk · \(prior.visits.count) steps") {
                                    if !prior.input.isEmpty { Text(verbatim:"Earlier input · "+prior.input) }
                                    if let first = prior.visits.first { address(first.from) }
                                    itinerary(prior.visits)
                                    Text("Return to this earlier review and discard the current attempt. This does not undo requests or read the site again.")
                                    Button("Return to earlier review") { session.restore(prior.id,access:access) }
                                        .accessibilityIdentifier("rig.journey.restore")
                                }
                            }
                        }
                    }
                }.frame(maxWidth:.infinity,alignment:.leading)
            }
        }
        .privacySensitive()
        .task(id:session.id) {
            session.load(access)
            do { try await ContinuousClock().sleep(until:session.deadline,tolerance:.zero) } catch { return }
            if !Task.isCancelled, session.phase != .ended { session.end("The five-minute session expired.") }
        }
        .task(id:session.policy?.grantId) { await session.monitor(access) }
        .task(id:session.verifiedUntil) {
            guard let limit = session.verifiedUntil else { return }
            do { try await ContinuousClock().sleep(until:limit,tolerance:.zero) } catch { return }
            if !Task.isCancelled, session.verifiedUntil == limit {
                session.end("Site approval expired or could not be confirmed. Session cleared.")
            }
        }
        .onDisappear { session.end() }
    }

    private var setup:some View {
        Panel {
            Text("Walk a test site you control").font(.title3.bold())
            Text("Use static HTML links and result headings. Each new site needs a manual walk. After checking the results, you can review a complete route for one uninterrupted replay.")
            Picker("Procedure",selection:$session.selected) {
                Text("Teach a new procedure").tag("")
                ForEach(session.templates) { item in Text(verbatim:item.title).tag(item.id) }
            }
            .onChange(of:session.selected) { _,value in
                session.selectedRevision = ""
                session.mode = value.isEmpty ? .teach : .replay
            }
            .accessibilityIdentifier("rig.journey.procedure")
            if let saved = session.procedure {
                Picker("Use this procedure",selection:$session.mode) {
                    Text("Replay").tag(GuideJourneySession.Mode.replay)
                    Text("Re-teach").tag(GuideJourneySession.Mode.revise)
                }.pickerStyle(.segmented)
                .onChange(of:session.mode) { _,_ in session.selectedRevision = "" }
                if session.mode == .replay && !saved.history.isEmpty {
                    Picker("Replay version",selection:$session.selectedRevision) {
                        Text(verbatim:"Current · v"+saved.revision).tag("")
                        ForEach(saved.history,id:\.revision) { version in
                            Text(verbatim:"v"+version.revision+" · \(version.steps.count) steps").tag(version.revision)
                        }
                    }.accessibilityIdentifier("rig.journey.revision")
                    if session.reviewingHistory {
                        Text("Check each step again under current access. You can save an earlier version as a new revision only after a complete matching replay.")
                    }
                }
                DisclosureGroup("Current fingerprints · \(saved.steps.count) steps") {
                    fingerprints(saved.steps)
                    ForEach(saved.history,id:\.revision) { old in
                        DisclosureGroup("Previous version \(old.revision)") { fingerprints(old.steps) }
                    }
                }
                if !session.reviewingHistory {
                    Button("Remove procedure…") { session.confirmRemoval() }
                        .accessibilityIdentifier("rig.journey.remove")
                }
            }
            siteChoice
            TextField("Optional input, such as a catalog item",text:$session.input).autocorrectionDisabled()
                .accessibilityIdentifier("rig.journey.input")
            Text("Use a short name of up to 30 letters, digits, hyphens or underscores. Whole path segments and whole words matching it become the input. Rig never types it into a site form.")
                .font(.callout).foregroundStyle(.secondary)
            if session.remaining < session.startCost {
                Text("This walk needs at least \(session.startCost) GETs. A new site approval is required for more reads.")
                    .foregroundStyle(.orange)
            } else if !session.url.isEmpty && session.start == nil {
                Text("Check the address and input. Replay must match the recorded start path and any HTTPS site and route restrictions. Use Re-teach to review a changed route.")
                    .foregroundStyle(.orange)
            }
            Button("Review site and first GET") { session.stageStart() }.buttonStyle(.borderedProminent)
                .disabled(session.start == nil).accessibilityIdentifier("rig.journey.reviewStart")
        }
    }

    @ViewBuilder private var siteChoice:some View {
        if let policy = session.policy {
            Picker("Approved start path",selection:$session.url) {
                Text("Choose a path…").tag("")
                ForEach(policy.routes,id:\.self) { path in Text(verbatim:path).tag(path) }
            }.accessibilityIdentifier("rig.journey.route")
            DisclosureGroup("Approved paths · \(policy.routes.count)") {
                ForEach(policy.routes,id:\.self) { path in
                    Text(verbatim:path).font(.callout.monospaced()).fixedSize(horizontal:false,vertical:true)
                }
            }
            Text("Only listed paths are eligible. Any other link, sign-in, redirect or changed approval ends this session. No credentials or production access. End the session to switch sites.")
                .font(.callout).foregroundStyle(.secondary)
        } else {
            TextField("http://127.0.0.1:8080/index",text:$session.url)
                .autocorrectionDisabled().font(.body.monospaced())
                .accessibilityLabel("Start URL").accessibilityIdentifier("rig.journey.url")
            Text("Enter the full URL with a port from 1024 to 65535. Only simple paths on this origin are supported. No private data, sign-in or production access.")
                .font(.callout).foregroundStyle(.secondary)
            if session.url.isEmpty {
                Button("Check for an approved HTTPS site") { session.discover(access) }
                    .accessibilityIdentifier("rig.journey.policy")
                Text("Checks this task’s permission in Rig without contacting a site. No custom HTTPS URLs.")
                    .font(.callout).foregroundStyle(.secondary)
            }
        }
    }

    private func fingerprints(_ steps:[GuideJourneyStep]) -> some View {
        ForEach(steps.indices,id:\.self) { i in
            let step = steps[i]
            Text(verbatim:"\(i+1) · from \(step.fromDigest.prefix(12)) · link \(step.linkDigest.prefix(12)) · to \(step.toDigest.prefix(12)) · heading \(step.outcomeDigest.prefix(12))")
                .font(.caption.monospaced()).fixedSize(horizontal:false,vertical:true)
        }
    }

    private func removal(_ saved:GuideJourneyTemplate) -> some View {
        Panel {
            Text(verbatim:"Remove "+saved.title+" and all of its previous versions from this session?")
            HStack {
                Button("Remove",role:.destructive) { session.remove(saved,access:access) }
                    .accessibilityIdentifier("rig.journey.confirmRemove")
                Button("Keep procedure") { session.keep() }
            }
        }
    }

    private func consent(_ review:GuideJourneySession.Pending) -> some View {
        Panel {
            Text(review.plan == nil ? "One request" : "Review every request").font(.headline)
            if let saved = session.baseline { Text(verbatim:saved.title) }
            if let link = review.link { Text(verbatim:"Selected link · "+link.label) }
            if !review.input.isEmpty {
                Text(verbatim:(review.plan == nil ? "Proposed input · " : "Input · ")+review.input)
                if review.plan == nil && review.page == nil {
                    Text("Check the exact paths below. Rig can confirm whether this input matched the procedure only after the walk.")
                        .font(.callout).foregroundStyle(.secondary)
                }
            }
            address(review.address)
            if let plan = review.plan {
                itinerary(plan)
                Text("Rig will issue these \(plan.count + 1) GETs in order, once. Each chosen link, path and ordered list of headings from the start page through the final result must match. A change stops the remaining requests. Each completed request may already be logged.")
            }
            if session.policy != nil {
                Text("Rig’s approved relay and the HTTPS site see every requested path, including any input it contains. The grant allows at most ten reads in total. No private data or credentials.")
            }
            Text("The server sees each requested path. Even a GET may have effects. Only use read-only test routes that you have inspected. No cookies, redirects, downloads, scripts, subresources, forms or credentials.")
            if review.page == nil && review.plan == nil {
                Text("This disposable session lasts up to five minutes and allows at most ten requests on the displayed origin. Each HTML response is limited to 256 KiB. Leaving Rig clears the active session.")
            }
            Toggle(review.plan == nil ? "I control this test site and approve this safe GET." :
                    "I control this test site and approve every listed GET and input for one run.",isOn:$session.confirmed)
                .accessibilityIdentifier("rig.journey.consent")
            HStack {
                Button(review.plan == nil ? "Read once" : "Run reviewed route once") { session.approve(review,access:access) }
                    .buttonStyle(.borderedProminent).disabled(!session.confirmed || !access.foreground())
                    .accessibilityIdentifier("rig.journey.read")
                Button("Cancel") { session.cancel(review) }
            }
        }.task(id:review.id) {
            do { try await ContinuousClock().sleep(until:review.deadline,tolerance:.zero) } catch { return }
            if !Task.isCancelled { session.cancel(review) }
        }
    }

    private func address(_ address:GuideJourneyAddress) -> some View {
        Text(verbatim:"GET "+address.url.absoluteString).font(.callout.monospaced())
            .fixedSize(horizontal:false,vertical:true)
    }

    private var presentation:some View {
        Picker("View",selection:$explore) {
            Text("List").tag(false)
            Text("Explore and filter").tag(true)
        }.pickerStyle(.segmented).accessibilityIdentifier("rig.journey.presentation")
    }

    @ViewBuilder private func prefixChoice(_ page:GuideJourneyPage) -> some View {
        if session.canReviewPrefix {
            Button("Review only confirmed steps (\(session.visits.count))…") {
                reviewingPrefix = page.presentation
            }.accessibilityIdentifier("rig.journey.prefix")
        }
    }

    private func prefixReview(_ page:GuideJourneyPage) -> some View {
        Panel {
            Text("Finish with the confirmed steps?").font(.headline)
            if let procedure = session.baseline { Text(verbatim:procedure.title) }
            if let target = session.target {
                Text(verbatim:"Exclude the unconfirmed step “"+target.label+"” to "+target.address.journeyPath+". Its request has already been sent.")
            }
            Text("The walk will end here. All later steps are excluded. You can review the shorter route before deciding whether to save it.")
            if !session.input.isEmpty { Text(verbatim:"Input · "+session.input) }
            if let start = session.visits.first?.from { address(start) }
            itinerary(session.visits)
            Button("Keep these steps for review") {
                session.confirmPrefix(on:page.presentation,access:access)
            }.disabled(!access.foreground()).accessibilityIdentifier("rig.journey.confirmPrefix")
            Button("Back to this step") { reviewingPrefix = nil }
                .accessibilityIdentifier("rig.journey.cancelPrefix")
        }
    }

    private func current(_ page:GuideJourneyPage) -> some View {
        Panel {
            address(page.address)
            Text("Static HTML · Only links and headings shown").font(.callout).foregroundStyle(.secondary)
            presentation
            if !session.visits.isEmpty && session.mode != .replay && session.target == nil {
                Button("Finish and review \(session.visits.count) steps") { session.finish() }
                    .buttonStyle(.borderedProminent).accessibilityIdentifier("rig.journey.finish")
            }
            if !session.canReadNext && session.target == nil {
                Text("Too few reads remain to continue. Review the observed steps or end the session.").foregroundStyle(.orange)
            }
            if session.target != nil, !page.hasUniqueHeading {
                Text(page.headings.isEmpty ? "No result heading found." : "Every result heading is repeated.")
                    .foregroundStyle(.orange)
                if !session.canReviewPrefix { Text("End the session and check the site.") }
            }
            prefixChoice(page)
            if explore {
                if let link = session.target {
                    Text(verbatim:"After “"+link.label+"” · Inspect a result heading").font(.headline)
                } else {
                    Text("Step \(session.visits.count+1) · Inspect a link to review its destination").font(.headline)
                    if page.links.isEmpty { Text("No further links.") }
                }
                GuideJourneyBrowser(page:page,session:session,access:access,stopped:false)
                    .id(page.presentation.uuidString+(session.target == nil ? "-links" : "-results"))
            } else {
                list(page)
            }
        }
    }

    @ViewBuilder private func list(_ page:GuideJourneyPage) -> some View {
            if let link = session.target {
                Text(verbatim:"After “"+link.label+"”").font(.headline)
                if page.hasUniqueHeading {
                    Text(session.expected == nil ? "Choose the exact heading required after this step." :
                        "The recorded result matches. Inspect the heading before continuing.")
                }
                ForEach(page.headings.indices,id:\.self) { i in
                    let heading = page.headings[i]
                    let matches = session.expected.map { page.result($0,value:session.input) == heading } ??
                        (page.headings.filter { $0 == heading }.count == 1)
                    Text(verbatim:heading).font(.body.bold())
                    if matches {
                        Button(session.expected == nil ? "Require this heading" : "Confirm matching result") {
                            session.chooseHeading(heading,on:page.presentation,access:access)
                        }.accessibilityIdentifier("rig.journey.heading")
                    }
                }
            } else {
                ForEach(page.headings.indices,id:\.self) { i in Text(verbatim:page.headings[i]).font(.headline) }
                Text("Step \(session.visits.count+1) · Choose a unique link").font(.headline)
                ForEach(page.links.indices,id:\.self) { i in
                    let link = page.links[i]
                    let matches = session.expected.map { page.next($0,value:session.input) == link } ?? page.unique(link)
                    Button { session.stageLink(link,on:page.presentation) } label: {
                        Label { Text(verbatim:link.label) } icon: { Image(systemName:"link") }
                    }.disabled(!matches || !session.canReadNext).accessibilityIdentifier("rig.journey.link")
                    Text(verbatim:link.address.journeyPath).font(.caption.monospaced())
                }
                if page.links.isEmpty { Text("No further links.") }
            }
    }

    private func drift(_ page:GuideJourneyPage) -> some View {
        Panel {
            Text("Stopped on a change · Step \(session.visits.count+1)").font(.headline)
            address(page.address)
            if session.canReteach {
                Text("Keep the \(session.visits.count) matching steps and teach the rest from this page. Any remaining requests from the old review have stopped. No changes are saved automatically.")
                Button("Re-teach from this step") {
                    session.reteach(on:page.presentation,access:access)
                }.accessibilityIdentifier("rig.journey.reteach")
            } else if session.reviewingHistory {
                Text("This earlier version could not be verified. End the session and re-teach from the current version to propose changes.")
            } else if session.canReviewPrefix {
                Text("This result has no unique heading. You can keep the earlier steps for review.")
            } else if session.remaining == 0 {
                Text("No reads remain. Inspect this response or end the session.")
            } else {
                Text("No unique replacement is available here. End this session and start a new walk to review a replacement.")
            }
            prefixChoice(page)
            presentation
            if let previous = session.approvedVisit {
                Text(verbatim:"Approved link · "+previous.link.label+" · "+previous.link.address.journeyPath)
                Text(verbatim:"Expected result · "+previous.heading)
                if session.target != nil { headingList(previous) }
                else { startingHeadings(previous) }
            }
            if let expected = session.approvedVisit?.step(session.input) ?? session.expected {
                fingerprints([expected])
                if let link = session.target { Text(verbatim:"Followed “"+link.label+"”. Current result headings") }
                else { Text("Current links and destinations") }
                if !explore && session.target == nil {
                    ForEach(page.links.indices,id:\.self) { i in
                        let link = page.links[i]
                        Text(verbatim:link.label+" · "+link.address.journeyPath)
                        let text = GuideJourneyVisit.caption(link.label,session.input,policy:page.address.policy) == expected.linkDigest
                        let path = GuideJourneyVisit.path(link.address,session.input) == expected.toDigest
                        Text(text && path ? "Link name and path match" : text ? "Destination changed" :
                             path ? "Link text changed" : "Neither matches").font(.caption)
                    }
                }
            }
            if explore {
                GuideJourneyBrowser(page:page,session:session,access:access,stopped:true)
                    .id(page.presentation)
            } else {
                ForEach(page.headings.indices,id:\.self) { i in
                    let label = page.headings[i]
                    Text(verbatim:label)
                    if session.target != nil, let step = session.approvedVisit?.step(session.input) ?? session.expected {
                        let matches = GuideJourneyVisit.caption(label,session.input,policy:page.address.policy) == step.outcomeDigest
                        let repeated = page.headings.filter { $0 == label }.count > 1
                        Text(matches ? (repeated ? "Repeated result heading" : "Required heading present") : "Other heading").font(.caption)
                    }
                }
            }
        }
    }

    @ViewBuilder private func headingList(_ visit:GuideJourneyVisit) -> some View {
        if visit.resultHeadings.count > 1 {
            DisclosureGroup("All \(visit.resultHeadings.count) result headings in order") {
                ForEach(visit.resultHeadings.indices,id:\.self) { index in
                    Text(verbatim:"\(index+1) · "+visit.resultHeadings[index])
                }
            }
        }
    }

    @ViewBuilder private func startingHeadings(_ visit:GuideJourneyVisit) -> some View {
        if visit.startHeadings.isEmpty {
            Text("Expected no starting headings.")
        } else {
            DisclosureGroup("Starting headings in order · \(visit.startHeadings.count)") {
                ForEach(visit.startHeadings.indices,id:\.self) { index in
                    Text(verbatim:"\(index+1) · "+visit.startHeadings[index])
                }
            }
        }
    }

    @ViewBuilder private func itinerary(_ plan:[GuideJourneyVisit]) -> some View {
        if let first = plan.first { startingHeadings(first) }
        ForEach(plan.indices,id:\.self) { i in
            let visit = plan[i]
            Divider()
            Text(verbatim:"\(i+1) · "+visit.link.label).font(.headline)
            address(visit.link.address)
            Text(verbatim:"Required heading · "+visit.heading)
            headingList(visit)
        }
    }

    private var summary:some View {
        VStack(alignment:.leading,spacing:12) {
            Panel {
                Text("Observed route · \(session.visits.count) steps").font(.headline)
                if let start = session.visits.first?.from { address(start) }
                itinerary(session.visits)
                Text("Each selected heading appeared in the corresponding response. This does not verify service health or an external action.")
                    .font(.callout).foregroundStyle(.secondary)
                if session.unusedInput {
                    Label("Input unused",systemImage:"exclamationmark.triangle").foregroundStyle(.orange)
                    Text(verbatim:"“"+session.input+"” did not match a whole path segment, selected link word or required heading word. This walk did not check that input.")
                    Text("Review these steps without an input, or end this session and teach a route that uses it.")
                    Button("Review as a fixed route") { session.reviewFixedRoute(access) }
                        .accessibilityIdentifier("rig.journey.fixedRoute")
                } else if session.mode != .replay || session.reviewingHistory { saving }
            }
            if !session.unusedInput { repeatReview }
        }
    }

    private var repeatReview:some View {
        Panel {
            Text("Replay in this session").font(.headline)
            if session.prior != nil {
                Text("A new run keeps only the route above as the earlier walk. Any saved version stays unchanged.")
            }
            if !session.input.isEmpty {
                Text(verbatim:"Current input · "+session.input)
                TextField("New input",text:$session.replacement).autocorrectionDisabled()
                    .accessibilityIdentifier("rig.journey.replacement")
            } else { Text("Fixed route · No input substitution.") }
            if session.remaining < session.visits.count + 1 {
                Text("This repeat needs \(session.visits.count+1) GETs. Too few reads remain in this session.")
            } else if session.repeatPlan == nil {
                Text("Check the input and remaining requests. A replacement must affect the route or an exact word without creating an ambiguous match.")
            }
            Button("Review complete route") { session.stageRepeat() }
                .disabled(session.repeatPlan == nil).accessibilityIdentifier("rig.journey.repeat")
        }
    }

    @ViewBuilder private var saving:some View {
        Divider()
        if let old = session.baseline {
            Text(verbatim:"Compared with "+old.title).font(.headline)
            ForEach(0..<max(old.steps.count,session.steps.count),id:\.self) { i in
                if !session.steps.indices.contains(i) { Text("Step \(i+1) removed") }
                else if !old.steps.indices.contains(i) { Text("Step \(i+1) added") }
                else {
                    let changes = session.steps[i].changes(from:old.steps[i])
                    Text(verbatim:"Step \(i+1) · "+(changes.isEmpty ? "unchanged" : changes.joined(separator:", ")+" changed"))
                }
            }
            if old.steps == session.steps {
                Text("The saved steps already match. A change to other headings affects only this session’s replay.")
            } else if old.history.count >= 19 {
                Text("The procedure already has 20 versions. Further revisions are unavailable.")
            } else {
                Text("The current version remains active until you save. Saving retains its fingerprints in private history.")
            }
        } else {
            TextField("Neutral procedure name",text:$session.name).autocorrectionDisabled()
                .accessibilityIdentifier("rig.journey.name")
            Text("Start with a letter or number. Use up to 80 letters, numbers, spaces, dots, hyphens or underscores. Keep names free of private data.")
                .font(.callout).foregroundStyle(.secondary)
            if session.templates.count >= 20 { Text("The session already has 20 procedures. Remove an unused one before teaching another.") }
            else if !session.name.isEmpty && session.newName == nil { Text("Use a different neutral name.").foregroundStyle(.orange) }
        }
        Text("Save only the name and fingerprints of paths, link text and required headings in this private task session. Other headings are compared only during this walk. Fingerprints may reveal predictable labels by guessing. No site address, page content or input value is stored as text.")
            .font(.callout).foregroundStyle(.secondary)
        if session.policy != nil {
            Text("HTTPS fingerprints also bind this exact origin and approved set of paths. Replaying later requires a fresh approval for the same site and paths.")
                .font(.callout).foregroundStyle(.secondary)
        }
        if session.reviewingHistory {
            if session.page == nil {
                Text("A restored review cannot replace the current version. Repeat the route successfully before saving.")
            }
            Button("Review saving as a new revision…") { session.confirmPromotion() }
                .disabled(!session.canPromote).accessibilityIdentifier("rig.journey.promote")
        } else {
            Button(session.baseline == nil ? "Save reviewed procedure" : "Save reviewed revision") { session.save(access) }
                .disabled(session.baseline.map { $0.steps == session.steps || $0.history.count >= 19 } ??
                          (session.newName == nil || session.templates.count >= 20))
                .accessibilityIdentifier("rig.journey.save")
        }
    }

    @ViewBuilder private var promotion:some View {
        if let latest = session.baseline, let version = session.replayVersion {
            Panel {
                Text(verbatim:"Save the steps from v"+version.revision+" as v\(latest.history.count+2)?").font(.headline)
                Text(verbatim:"This keeps the current name and moves "+latest.title+" into private history. No permissions are saved.")
                if let start = session.visits.first?.from { address(start) }
                itinerary(session.visits)
                Button("Save replayed steps as a new revision") { session.save(access,promoting:true) }
                    .disabled(!session.canPromote).accessibilityIdentifier("rig.journey.confirmPromotion")
                Button("Keep current version") { session.keep() }
            }
        }
    }
}
