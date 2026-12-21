import SwiftUI

@MainActor @Observable
final class GuidePageReadConsent: Identifiable {
    struct Review: Identifiable {
        let id = UUID()
        let address: GuidePageAddress
        let deadline = ContinuousClock.now.advanced(by:.seconds(60))
    }

    let id = UUID()
    var input:String {
        didSet {
            if input != oldValue, let review { edit(review) }
        }
    }
    var confirmed = false
    private(set) var review:Review?
    private(set) var loading = false
    private(set) var notice = ""
    private var revoked = false
    @ObservationIgnored private var transfer:GuidePageRead?

    init(previous:GuidePageAddress?) { input = previous?.url.absoluteString ?? "" }

    func prepare() {
        guard !revoked, !loading, review == nil, let address = GuidePageAddress(input) else { return }
        confirmed = false
        notice = ""
        review = Review(address:address)
    }

    func edit(_ shown:Review, expired:Bool = false) {
        guard review?.id == shown.id else { return }
        review = nil
        confirmed = false
        notice = expired ? "Permission expired. Review the request again." : ""
    }

    func revoke() {
        revoked = true
        transfer?.cancel()
        transfer = nil
        input = ""
        review = nil
        confirmed = false
        loading = false
        notice = ""
    }

    func read(_ shown:Review, permitted:@escaping @MainActor () -> Bool,
              received:@escaping @MainActor (GuidePageAddress,WebGuideImportedPage) -> Void) {
        guard !revoked, permitted(), !loading, confirmed, review?.id == shown.id,
              GuidePageAddress(input) == shown.address else { return }
        guard ContinuousClock.now < shown.deadline else { edit(shown,expired:true); return }
        edit(shown)
        loading = true
        transfer = GuidePageRead(shown.address) { [weak self] data in
            guard let self, !self.revoked else { return }
            self.transfer = nil
            self.loading = false
            guard permitted(), self.input == shown.address.url.absoluteString else { self.revoke(); return }
            guard let data else {
                self.notice = "The local page request failed or returned an unsupported response. Check the address, response type and size before reviewing again."
                return
            }
            guard let page = try? WebGuideImportedPage.parse(data) else {
                self.notice = "The HTML could not be safely displayed. Use a UTF-8 page with a heading or other visible controls. Review the page again before retrying."
                return
            }
            guard permitted() else { self.revoke(); return }
            received(shown.address,page)
        }
    }
}

struct GuidePageReadReview: View {
    @Bindable var consent: GuidePageReadConsent
    let permitted: @MainActor () -> Bool
    let received: @MainActor (GuidePageAddress,WebGuideImportedPage) -> Void
    let cancel: @MainActor () -> Void

    var body:some View {
        ScrollView {
            Panel {
                Label("Read a local test page",systemImage:"doc.viewfinder").font(.title3.bold())
                if consent.loading {
                    ProgressView("Reading one HTML response…")
                    Text(verbatim:"GET " + consent.input).font(.callout.monospaced())
                } else if let review = consent.review {
                    Text("Review this one request").font(.headline)
                    Text(verbatim:"GET " + review.address.url.absoluteString)
                        .font(.body.monospaced()).fixedSize(horizontal:false,vertical:true)
                    Text("The local server will receive this path and may log it. A GET can trigger server actions. Use only a read-only test page you control, without credentials or private data.")
                    Text("Rig sends no project or lesson content, cookies or sign-in details. It refuses redirects and keeps up to 256 KiB of HTML in memory. The offline copy runs no page scripts, submits no forms and follows no links.")
                    Toggle("I own this approved local test site. This GET is safe and does not contact production.",isOn:$consent.confirmed)
                    HStack {
                        Button("Read this page once") {
                            consent.read(review,permitted:permitted,received:received)
                        }.buttonStyle(.borderedProminent).disabled(!consent.confirmed || !permitted())
                            .accessibilityIdentifier("rig.imported.readOnce")
                        Button("Edit address") { consent.edit(review) }
                    }
                    .task(id:review.id) {
                        do { try await ContinuousClock().sleep(until:review.deadline,tolerance:.zero) } catch { return }
                        if !Task.isCancelled { consent.edit(review,expired:true) }
                    }
                } else {
                    Text("Enter a local HTTP address with the numeric host 127.0.0.1, a port from 1024 to 65535 and a path starting with /. Use simple ASCII names without credentials, query strings or fragments.")
                    TextField("http://127.0.0.1:8080/example.html",text:$consent.input)
                        .textFieldStyle(.roundedBorder).font(.body.monospaced()).autocorrectionDisabled()
                        .accessibilityLabel("Local test page URL").accessibilityIdentifier("rig.imported.localAddress")
                    Text("Rig keeps the address and page in this view only. Each read needs a separate review.")
                        .font(.callout).foregroundStyle(.secondary)
                    Button("Review GET request") { if permitted() { consent.prepare() } }
                        .disabled(GuidePageAddress(consent.input) == nil || !permitted())
                        .accessibilityIdentifier("rig.imported.reviewRead")
                }
                if !consent.notice.isEmpty { Text(verbatim:consent.notice).accessibilityAddTraits(.updatesFrequently) }
                Button(consent.loading ? "Stop reading" : "Cancel",action:cancel)
                    .keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("rig.imported.cancelRead")
            }
        }.frame(maxWidth:.infinity,maxHeight:.infinity)
        .privacySensitive()
        .onDisappear { consent.revoke() }
    }
}
