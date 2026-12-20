# Finding engineers and their work

**Accepted architecture direction • 19 December 2026.** Rig should answer “Who owns this service?”, “What is waiting for my review?” and “Which change did @sam make?” without a photo, an uploaded file or a new login system. An engineer is a person with a role in a particular context. The same person can be a reviewer on one project, an on-call responder on a second and a reader on a third.

## How an engineer sees it

| Request | What Rig should do |
| --- | --- |
| “What needs me today?” | Use the caller's already established identity. Show authorized pending reviews, blockers and changed requirements grouped by project and due date. Explain why each appears. |
| “Show open reviews for sam@north.example” | Resolve the email in the selected organization's permitted directory. Follow confirmed account links to review requests. Filter the results using the caller's grants. |
| “What did @sam change before the incident?” | Resolve a source-qualified username, then compare permitted revisions, builds, deployments and incident time. A commit and an incident occurring together do not establish responsibility. |
| “Who owns checkout and who is on call now?” | Read the current service catalog and time-bounded rotation. Show a team and a responder separately, each with an observation time. A frequent contributor may be neither. |
| “Hand this problem to Sam Lee” | If several visible people match, ask the engineer to choose using permitted team and account labels. Preview exactly what the recipient may receive. Sending, assigning or inviting requires a separate authorized action. |

The selected account and organization must be visible in terminal and Mac views. A person in the query is the **subject**. The authenticated **caller** determines access. Never impersonate a subject, replace the session or expand access to answer a question. No company-wide activity feed, employee scoring or productivity rankings.

## Why a name is useful and an ID is necessary

- [OpenID Connect Core §5.7](https://openid.net/specs/openid-connect-core-1_0.html#ClaimStability) specifies an issuer and subject pair as the stable identifier from an ID token. Pairwise subjects can differ across clients. [SCIM §3.1](https://www.rfc-editor.org/rfc/rfc7643.html#section-3.1) distinguishes the provider's stable resource ID from editable user attributes. Support the organization's authorized directory projection without requiring a particular identity protocol.
- [Microsoft Entra](https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference) documents mutable email and preferred username claims. [GitHub](https://docs.github.com/en/enterprise-cloud@latest/rest/users/users#get-a-user-using-their-id) distinguishes account ID from a changeable login. [Git](https://git-scm.com/docs/git-commit) permits an explicit author identity. Treat commit author text as an attribution hint only.

Keep an opaque Rig principal in an organization. Bind external accounts to it using the approved directory, issuer or source tenant and immutable source ID. A mapping must come from a trusted assertion or explicit verified link. Keep service accounts, groups, bots and people distinct. Record an automation's executing account separately from the human who authorized it. One human may use several tools or devices. A new device or token alone does not create a new person. Never join organizations on a personal identifier.

Use email, usernames, team labels and display names as scoped search terms. Prefer exact matches, respect the provider's case rules and alias validity periods, and preserve punctuation and plus tags unless the source explicitly says otherwise. Show only permitted fields. If ambiguous, return a choice among visible candidates. If unresolved or hidden, return the same neutral “No available match” response. Prevent enumeration with scoped lookups, result limits and rate limits. Keep emails out of model prompts, search vectors, logs and shared events by default.

On rename, resolve new queries against the current directory and keep historical events attached to their original principal. For a historical alias lookup require the requested time, a reliable alias history and current permission to see it. On departure, revoke sessions, re-evaluate pending approvals and route outstanding work to the accountable team for reassignment. Reusing an email never inherits history, grants, assignments or approval authority. Keep prior attribution only as retention rules permit. A disputed link blocks further cross-source joins. Correct the mapping with an audit trail, invalidate dependent claims and replay authorized evidence.

Personal mode uses a local profile without needing an email or directory. Linking it to a company workspace requires explicit confirmation of the account and data to share. The device's OS login, current folder, Git email and a typed name cannot perform this link.

## Roles and permissions

| Role in a project | Example workflow | Limit |
| --- | --- | --- |
| Contributor | Resume tasks, find a service, draft a change | A request to change a service conveys no ownership of it. |
| Reviewer | Examine evidence and approve an exact proposal within a delegated scope | Reviewing a PR does not grant access to an incident or approval of a deployment. |
| On-call engineer | Correlate an alert with an artifact and timeline during an assigned shift | A schedule entry alone cannot grant tool permissions. |
| Team lead or project administrator | Triage blockers, maintain membership or archive a project where authorized | Administrative rights do not imply permission to read private notes or another team's source. |
| Read-only participant | Read authorized decisions, release summaries and handovers | No mutation or delegated authority. |

Roles overlap and change over time. Keep role, source access and the right to approve a specific action separate. A title, email domain or username pattern cannot assign a role.

## Fictional directory and work scenarios

Use the [second example dataset](examples/work-scenario.json) to seed synthetic services. This is an answer key for design review. The current daemon does not resolve directory identities. Each case starts from the original state and uses only its specified variations. Keep hidden principals, links, grants and expected results outside model context.

| Situation | Evidence and decisive check |
| --- | --- |
| Email, username and “me” | The same pending review should surface via three lookups with one stable person and no duplicate across transports. A query about someone else never uses that person's permissions. |
| Same name, new handle, reused address | Distinguish two visible people with the same display name. Change a handle, then reassign an address to a different person. Existing authorship stays with its original ID. Reject any unverified automatic link. |
| Collision across organizations | The other company's matching handle and contact cannot appear in results, counts, timing-dependent suggestions, logs or exports. Test direct and MCP delivery and account switching. |
| Service incident | A team owns checkout, an engineer is currently on call, a colleague authored a change and a bot built it. Look up the rotation at the requested time. Missing or overlapping shifts leave current responder unresolved. |
| Incomplete CI | A required integration run is missing on the reviewed revision even though unit tests passed. Keep release readiness unresolved. Never infer success from a green subset. |
| Handover | A reader can see the review, but cannot read the incident. Preview only the common permitted subset. Losing access while the preview is open invalidates that preview. |

Treat cross-source identity precision, unresolved links, false merges and false splits separately. Any wrong-person association that transfers visibility, action authority or attribution fails the case. Preserve the ability to answer from one source when links to another are unavailable.
