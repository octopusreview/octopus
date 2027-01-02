# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.4.54] - 2027-01-02

### Security

- File paths are escaped before they are shown in the repository graph tooltip.
- Indexing a local repository from the CLI needs the "manage repositories" permission, as connecting a repository already does. Without it, `mergwell review` still runs, without the indexed context.
- Saving a Linear team or Jira project for a repository checks that the repository belongs to your organization.
- Names and other values placed into notification emails are shown as plain text and can no longer add links or formatting.
- Deleting a pull request review is recorded in the audit log.

Thanks to the researchers who reported these privately.

## [1.4.53] - 2027-01-02

### Changed

- While new security reports are paused, the bug bounty page no longer shows the swag and credits rewards or the submit buttons. The contact channels stay for following up on a report already sent.

## [1.4.52] - 2027-01-02

### Security

- Community reviews (the GitHub Action without an API key) now take the pull request from GitHub, not from the request. The pull request must be open and at the commit the Action names; title, author and diff are read from GitHub. A `community-<owner>` organization is used only when community mode created it, and organizations created in the app can no longer take a name that starts with `community`. There is also a shared daily limit on community reviews. With an API key nothing changes.
- On a public repository, mentioning the bot starts a review only for people with write access to the repository. Replies to findings and 👍/👎 reactions count as feedback under the same rule. Automatic reviews on new commits are unchanged, and private repositories work as before.
- The repository rules file is read from the base branch, like the ignore file, so a pull request is reviewed under the rules that were in place before it.
- Only models from the catalogue can be run or saved. A model name sent by the CLI, or saved as an organization or repository model, that is not an active catalogue model is replaced by the configured default. **Self-hosted installs:** models added through the admin page, including Ollama models, work as before.
- A member with only the "manage members" permission can no longer make someone an admin, change or remove an admin, or grant a permission they do not hold themselves.
- The package analyzer only analyses a repository through your GitHub connection when the repository is connected to your organization. Other repositories are read without it, so only public ones work. A deep dive checks credits and the spending limit first.
- Transferring a repository to another organization no longer carries the sending organization's GitHub connection with it.
- Accepting an invitation now always takes a press on the Accept button. The link in the email opens the confirm page.
- A Slack workspace can be connected to one organization at a time.
- Smaller checks: knowledge "enhance" checks credits and the spending limit; coupon redemption is rate limited and the redemption limit holds under parallel requests; projects from a self-managed GitLab host do not release the welcome credit; reranking is recorded as served by the platform key.
- CLI 0.7.3: the compiled CLI no longer loads `bunfig.toml` or `.env` from the folder it is started in (export such settings in your shell instead). The first-run wizard refuses plain HTTP to a public server, as `login` does. Credentials in a git remote URL are removed before the URL is sent or shown. `skills install` and `skills update` refuse to write through a symlink or outside the project. The local agent does not return `.git` contents, `.env` files or git-ignored files. The browser opener accepts only web links.

### Changed

- The bug bounty page shows the same reward ranges as the security policy, and both pages say that new reports are paused while the reports received up to 2 January 2027 are answered.
- The dashboard label for the GitHub connection reads "Read-only code access".

Thanks to the researchers who reported these privately.

## [1.4.51] - 2027-01-02

### Security

- Sign in with Microsoft no longer accepts an address that only the signing-in tenant vouches for. On an app open to every Microsoft tenant, a sign-in is matched to an existing account, or allowed to create one, only when Microsoft reports the address as verified by the domain's owner (the `xms_edov` claim). Before this, the administrator of any Microsoft tenant could sign in as another user by setting that user's address on an account of their own. Self-hosters who enabled Microsoft sign-in with `MICROSOFT_TENANT_ID` unset or set to `common` should update, then add the optional ID-token claims `email` and `xms_edov` to their app registration; until they do, only people who already signed in with Microsoft can use it. Instances that name one tenant are unchanged. Thanks to the researchers who reported this privately.
- Organization API tokens now follow the person who created them. A token stops working when its creator is removed from the organization or banned. Creating an organization token from the CLI (`mergwell setup-token` and the first-run wizard) needs the "manage API tokens" permission, as the settings page already did; `mergwell login` works for every member as before. Connecting and indexing a repository from the CLI needs the "manage repositories" permission, as on the web.
- Chat answers use only conversations the person asking may open. Before, answers could draw on other members' private chats, on chats their owner had deleted or stopped sharing, and on another member's local agent. Deleting a chat now also removes its stored search data. The CLI chat command can no longer open or write to another member's private chat. Slack answers no longer use past chat history.
- Connecting the GitHub App needs the "manage integrations" permission, and the person connecting must control the installation: their own account for a personal installation, or admin rights on every repository it covers for an organization. Access to a single repository is no longer enough.
- A self-managed GitLab host is checked when it is saved and on every request: HTTPS only, no private, loopback or metadata addresses, no redirects, and pagination stays on the connected host. **Self-hosted installs:** if your GitLab is on a private network, list its origin in the new `GITLAB_ALLOWED_PRIVATE_ORIGINS` setting; plain-HTTP GitLab hosts are no longer accepted.
- Deleting or cancelling a review, starting or cancelling an analysis, and creating, editing, pinning, deleting or restoring a knowledge document need the "configure reviews" permission, on the web and from the CLI. Every member can still read reviews and knowledge documents. A knowledge document deleted from the CLI no longer stays in search results.
- Chat is charged by the key that answers. Chat runs on the platform's key, so it now uses credits and the spending limits even when an organization has saved an Anthropic key of its own. Reviews on your own key are unchanged. The out-of-credits message in chat no longer suggests adding a key.
- Smaller checks: the Slack channel list needs membership and the "manage integrations" permission; the invitations list no longer returns invitation tokens; extra permissions are cleared when a member is removed or re-invited; redeeming a coupon checks membership; the login page only redirects to pages on this site; the realtime typing indicator takes the sender from the session; the site chat's rate limit uses the real client address.

Thanks to the researchers who reported these privately.

## [1.4.50] - 2027-01-02

### Added

- The package analyzer now reports known vulnerabilities. Each installed version is looked up in the public advisory database (OSV.dev, which includes GitHub's advisories), so a vulnerable version shows its advisories, their severity and the version that fixes them. This is a lookup, not a model's opinion. A range such as `^15.1.0` is checked at the version your lockfile installs (`package-lock.json`, `bun.lock`, `pnpm-lock.yaml` or `yarn.lock`); a range with no lockfile entry is listed in the scan log as not checked. Package names and versions are sent to OSV.dev for the lookup; packages in your private scopes are not.
- Packages on the safe list are still checked for known vulnerabilities. A trusted package can ship a vulnerable version.

### Changed

- A repeated scan of the same commit reuses the earlier result for one hour instead of indefinitely, because new advisories are published against code that has not changed.

## [1.4.49] - 2027-01-02

### Security

- Magic-link sign-in tokens are now stored hashed. This closes a published weakness in the sign-in library (GHSA-965c-763c-88jm) that affected installations using magic links together with Google, GitHub or Microsoft sign-in. If you self-host, update to this version. A magic link requested before the update no longer works; request a new one.

## [1.4.48] - 2027-01-01

### Changed

- Server settings are now named `MERGWELL_…` instead of `OCTOPUS_…`, for example `MERGWELL_DATA_KEY` and `MERGWELL_SELF_HOSTED`. The old names still work: the server reads the new name first and falls back to the old one, so an existing `.env` needs no change. When you rename a setting, keep its value. Versions before 1.4.48 read only the old names.
- Self-host compose files read `MERGWELL_VERSION`, `MERGWELL_PORT` and `MERGWELL_OLLAMA_BIND`, and still accept the old names.
- Forgejo connector: `MERGWELL_URL` and `MERGWELL_CONNECTOR_TOKEN` replace `OCTOPUS_URL` and `OCTOPUS_CONNECTOR_TOKEN`. A connector file with the old names keeps working.
- Docs, the `.env` generator and `.env.example` show the new names.

## [1.4.47] - 2027-01-01

### Changed

- GitHub Action docs: the example workflow file is now `.github/workflows/mergwell.yml`. An existing workflow file keeps working under any name.
- The agent skill is now named `mergwell` (folder `skills/mergwell/`, used as `/mergwell`), and the Claude Code commands are `mergwell-fix` and `mergwell-changelog`. The old download addresses redirect. A skill or command you already saved keeps working under its old name until you replace it.
- CLI 0.7.2: `mergwell skills install octopus-fix` installs `mergwell-fix`, and `mergwell skills update` moves a command installed under an earlier name to the new one (the command becomes `/mergwell-fix`).
- The fix command now asks for a re-review by mentioning `@mergwell`.

## [1.4.46] - 2027-01-01

### Changed

- The repository rules file is now `.mergwell.md`. `.octopus.md` keeps working, and nothing needs to change in your repository; if both exist, `.mergwell.md` is used. Repository settings show the new name.

## [1.4.45] - 2027-01-01

### Fixed

- Ask: refreshing the docs the chat answers from no longer leaves a second copy of some sections, or sections of a page that was renamed.
- Reviews on GitHub: a file that was only renamed or moved, with no changed lines, no longer makes the review "incomplete" and fails the check. The reviewer is told about the rename and the file counts as covered.

## [1.4.44] - 2027-01-01

### Changed

- The docs now call the ignore file `.mergwellignore`, and its page moved to `/docs/mergwellignore` (the old address redirects). The page says where the file applies: connected repositories, the GitHub Action and the CLI. `.octopusignore` keeps working.
- In a review's coverage details, files left out by the ignore file are now labelled "Repository ignore file policy".

### Fixed

- CLI 0.7.1: the CLI now applies the repository's ignore file (`.mergwellignore`, or the earlier `.octopusignore`) before it sends anything. Files it lists are left out of the diff for `mergwell review`, out of local indexing, and out of the agent's code search results. If the ignore file cannot be read, the command stops. Update with `mergwell update`.

## [1.4.43] - 2027-01-01

### Changed

- An ignore file spelt `.mergewellignore`, with an extra "e", is read as well, so a typo in the file name does not leave a repository without its rules.

### Fixed

- Reviews started by the GitHub Action now apply the repository's ignore file. Before, the files it lists were left out of indexing and of reviews run through the GitHub App, but a review run through the Action still included them. The ignore file is read from the default branch. If it cannot be read, the review stops instead of running without it.

## [1.4.42] - 2027-01-01

### Changed

- The ignore file can now be named `.mergwellignore`. `.octopusignore` keeps working and nothing needs to change in your repository. If a repository has both files, the rules in both apply.

## [1.4.41] - 2027-01-01

### Changed

- The website, docs, in-app instructions, `llms.txt` and the agent skill now show the CLI command as `mergwell` (for example `mergwell login`, `mergwell review --pr 42`). The earlier name, `octp`, keeps working until 30 June 2027.

## [1.4.40] - 2027-01-01

### Changed

- The CLI installer for macOS and Linux now adds its folder to your `PATH` itself, for zsh and bash, so `mergwell` works in every new terminal without a manual step. Before, it printed a line for you to add.

## [1.4.39] - 2027-01-01

### Changed

- CLI 0.7.0: help and messages now say `mergwell`, and the CLI talks to `mergwell.ai`. New installs keep settings in `~/.mergwell`, and the variables are named `MERGWELL_*` (for example `MERGWELL_HOME`, `MERGWELL_INSTALL_DIR`). Nothing changes on a machine that already has `~/.octopus`: the folder stays in use, and the earlier `OCTOPUS_*` names are still read.

## [1.4.38] - 2027-01-01

### Changed

- The CLI command is now `mergwell`, with `mgw` as a short alias. The previous command, `octp`, keeps working until 30 June 2027. Run the installer again to get the new names; your login and settings stay as they are.

## [1.4.37] - 2027-01-01

### Fixed

- The "Purchase Credits" dialog now shows a "Replace card" link next to your saved card. Before, if the card was declined, the dialog asked you to update it but gave no way to do that.

## [1.4.36] - 2027-01-01

### Security

- Updated Next.js from 16.4.6 to 16.5.3. This brings in the fixes from the Next.js security release of 15 December 2026. If you self-host, update to this version.

## [1.4.35] - 2026-12-29

### Changed

- The product has a new name, Mergwell, and a new logo. The app, the docs, the emails, the CLI's messages and the review comments now use it. Your account, repositories, settings and API keys stay as they are.
- The site's address is now `https://mergwell.ai`. Pages on the previous address redirect there. API calls to the previous address keep working for the next six months, so an existing GitHub Action or CLI setup needs no change today.
- You can ask for a review by mentioning `@mergwell` in a pull request comment, or `/mergwell` on Forgejo. The earlier mention keeps working.
- Self-hosted installs need no configuration change. Environment variables, image names and the `octp` command keep their names.

## [1.4.34] - 2026-12-02

### Changed

- The About page and the licence now name SC Technology Limited, the company that builds and runs Mergwell.

## [1.4.33] - 2026-11-26

### Changed

- On the hosted product, a sign-up from an account that is later banned no longer counts in Mergwell's own sign-up reporting. Nothing changes for your account or your data.

## [1.4.32] - 2026-11-23

### Added

- Operators can refuse sign-ups from domains that share a mail server. See `SIGNUP_BLOCKED_MX_HOSTS` in [.env.example](.env.example).

### Changed

- Coupon redemption now checks for a qualifying signal from your account or organisation. Signing in with Google, GitHub or Microsoft counts, as does signing in with a password on a self-hosted install. Organisation signals include a connected repository, a purchase or your organisation’s own AI provider key. If neither your account nor your organisation has a qualifying signal, you’ll be asked to connect a repository first.

## [1.4.31] - 2026-11-22

### Fixed

- After a pull request merges, if Mergwell cannot read any files it needs to update and GitHub confirms the default branch changed, Mergwell preserves the index and marks the repository for a full re-index.

## [1.4.30] - 2026-11-21

### Fixed

- When your repository lists a `.octopusignore` file and Mergwell can't read it while preparing a review, the review now stops before any diff is sent to the model. You'll see "Review failed during preparation" and can request the review again.

## [1.4.29] - 2026-11-21

### Fixed

- Mergwell Cloud could briefly refuse database connections at busy moments or during an update, which failed a few page loads. Each service now keeps fewer connections open, so the limit is no longer reached.

## [1.4.28] - 2026-11-21

### Fixed

- If Mergwell can't read your `.octopusignore` rules after a GitHub pull request merges, it now stops the update, preserves the existing index and marks it stale for the next full re-index.

## [1.4.27] - 2026-11-21

### Changed

- The Not a Rabbit page is now a short explainer on reviewing beyond the diff: what a diff-only review misses, what a full-codebase review does instead, and where each one fits.

## [1.4.26] - 2026-11-21

### Fixed

- The Greptile comparison page had Greptile's pricing and self-hosting wrong. It now matches Greptile's own site: credits with no seat fees, a free Starter plan, and self-hosting on its Enterprise plan.

## [1.4.25] - 2026-11-21

### Fixed

- The Not a Rabbit page still showed a coupon code that is no longer active. The coupon box has been removed.

## [1.4.24] - 2026-11-21

### Fixed

- The comparison pages still described CodeRabbit as a SaaS-only product in three places. It also offers self-hosting on its Enterprise plans, and the pages now say so.

## [1.4.23] - 2026-11-15

### Added

- Mergwell Cloud can now report its completed sales for a period to our own advertising tool. Nothing changes for customers.

## [1.4.22] - 2026-11-15

### Changed

- Docs, comparison pages and blog posts are now served from a short-lived cache, so the server no longer rebuilds them for every visit. If you are signed in, the Dashboard button on these pages appears a moment after the page loads.

## [1.4.21] - 2026-11-15

### Added

- A page on self-hosted AI code review: what stays on your own servers, what you need to run it, what it costs, and when Mergwell Cloud is the better choice.
- A comparison of eight AI code review tools, with prices and features read from each vendor's own site.
- The pricing page now shows what a review typically costs, by model and by review size.

### Fixed

- The CodeRabbit comparison page said CodeRabbit could not be self-hosted. It can, on its Enterprise plans.
## [1.4.20] - 2026-11-14

### Added

- A new docs page, "Which model should review your code", shows what each review model has cost per review on Mergwell Cloud over the last 30 days, when to pick which, and where to switch.

## [1.4.19] - 2026-11-14

### Added

- Each blog post now ends with links to up to three related posts.
- Blog posts and comparison pages now show their own preview card when a link is shared, instead of one image for every page. A post with a cover image keeps it.

### Changed

- The homepage now opens by saying what Mergwell is: AI code review for every pull request. The setup prompt is still on the first screen, with a button to copy it.

### Fixed

- A blog post's "last modified" date in the sitemap and in search data now changes only when the post's text is edited.
- llms.txt named Claude Opus 5 as the Mergwell Cloud default model. The default is Claude Opus 5.5.

### Security

- The Mergwell Cloud site now tells browsers to keep using HTTPS for a year (HSTS). Self-hosted installs are not changed.

## [1.4.18] - 2026-11-14

### Fixed

- On a phone, the buttons in the top navigation, the docs header and the two links under the homepage headline are easier to tap. They look the same as before.

## [1.4.17] - 2026-11-14

### Fixed

- A mistyped or outdated address on the Mergwell site now shows a "page not found" page instead of sending you to the sign-in screen. Pages that need you to be signed in still take you to sign-in and bring you back afterwards.
- The addresses /pricing and /about now take you to the pricing and about pages in the docs.
- Page titles in the browser tab and in search results no longer show "Mergwell" twice.

## [1.4.16] - 2026-11-13

### Security

- Mergwell now checks the Elasticsearch server's certificate before sending indexing logs over HTTPS. If you self-host Elasticsearch with a private or self-signed certificate, set NODE_EXTRA_CA_CERTS to its CA file, or indexing logs will stop being written.

## [1.4.15] - 2026-11-13

### Fixed

- Connecting GitHub no longer fails with "Install verification unavailable" after a brief internal connection drop. Mergwell now retries before giving up.

## [1.4.14] - 2026-11-13

### Added

- Claude Fable 5.2 is available as a review model, at $8 per million input tokens and $40 per million output tokens. On a very large pull request it can review the complete change, as Fable 5.1 can. Your current model stays selected until you change it.

## [1.4.13] - 2026-11-12

### Fixed

- Reviews on Qwen models through Alibaba Cloud no longer fail when the model takes longer than five minutes to answer.
- A review whose AI provider sends nothing for five minutes now fails once with its failure code, instead of waiting a second five minutes on a retry.

## [1.4.12] - 2026-11-12

### Fixed

- Highlight badges on the repository graph are readable in light mode.
- Settings pages and the app shell show an error page with a "Try again" button when they fail to load, instead of a blank page.
- "Try again" on error pages now loads the page again; before, it could show the same error.

## [1.4.11] - 2026-11-12

### Fixed

- If a review's worker stops mid-run, the retried job reuses the unfinished GitHub check and finishes the interrupted comment instead of leaving them behind.
- An interrupted review attempt is kept in the review history, noting when the AI provider's result is unknown.

### Upgrade notes

- Apply the `20261112150000_review_attempt_id` migration before starting instances with this change. It adds one nullable column to `pull_requests`.

## [1.4.10] - 2026-11-12

### Fixed

- A failed review now shows a failure code, and the AI provider's request identifier is no longer stored.
- A review interrupted by a temporary AI provider failure is retried once automatically before it is reported as failed.

### Upgrade notes

- Apply the `20261112090000_review_generation_retry` migration before starting instances with this change. It adds two columns and a unique index to `ai_usages` and one column to `review_attempt_outcomes`; the index build briefly blocks writes to `ai_usages` on large tables.

## [1.4.9] - 2026-11-12

### Added

- Releases can now pause job processing cluster-wide, wait for running reviews and indexing to finish, and resume, instead of interrupting work in progress. See docs/rollout-drain.md in the repository.

### Upgrade notes

- Apply the `20261111130000_queue_drain_state` migration before starting instances on this version. It adds two tables. A review worker that cannot read them does not start processing jobs.
- Workers on earlier versions do not take part in a drain: they keep processing jobs and are not listed in its status. Use a drain only once every running worker is on this version or later. See docs/rollout-drain.md in the repository.

## [1.4.8] - 2026-11-12

### Security

- Update the Sentry SDK to 10.75.2 and nodemailer to 10.5.0 to pick up upstream security fixes.

## [1.4.7] - 2026-11-12

### Fixed

- On SIGTERM or SIGINT, server shutdown waits up to five minutes for active queue jobs, including reviews and indexing, to finish before exiting.

## [1.4.6] - 2026-11-11

### Changed

- Update the OpenAI SDK to version 7.

## [1.4.5] - 2026-11-11

### Security

- Update Next.js to 16.4.6 and sharp to 0.35.5 to pick up upstream security fixes, including advisories in image optimization and Server Actions.

### Upgrade notes

- No database migrations in this release. Self-hosted instances upgrading from 1.4.4 only need the new image; those upgrading from older versions should follow the intervening upgrade notes first.

## [1.4.4] - 2026-11-11

### Fixed

- Stop re-indexing a repository every hour when GitHub has blocked access to it (HTTP 451). It stays marked as failed and can still be retried by hand.

### Upgrade notes

- Apply the `20261111120000_repository_index_blocked_at` migration before starting 1.4.4 instances. It adds one nullable column.

## [1.4.3] - 2026-11-11

### Fixed

- GitHub indexing shares rate-limit waits across workers and automatically resumes eligible background indexes.
- Scope community review reuse to the owning organization, repository identity and posting mode, and check identity when starting and polling jobs.
- Keep clone credentials and upstream error text out of large-review failure comments, statuses and logs.
- The indexing log viewer withholds message text that may contain paths or credentials, pages long histories, and warns when messages may be duplicated or missing.

### Upgrade notes

- Apply these migrations before starting 1.4.3 instances: `20261106120000_sync_log_attempt_marker`, `20261108123000_community_job_repository_external_id`, `20261108235500_large_review_failure_fingerprint` and `20261109010000_github_index_rate_secret`. All four only add tables or nullable columns.
- Let in-flight indexing, community review and large-review jobs finish, then stop workers on earlier versions before starting 1.4.3 workers. Older workers ignore the shared GitHub cooldown and can still send unsanitized log and failure text.
- Conflicting community review requests now return HTTP 409 without a job ID. Existing GitHub Action clients may fail on this response.

## [1.4.2] - 2026-11-10

### Fixed

- Prevent abandoned queue workers from settling a later review or indexing retry.

### Upgrade notes

- This release upgrades the job queue library (pg-boss 12.37.1). The first upgraded instance to start, including a web instance that only enqueues jobs, migrates the shared queue schema. Stop every review worker on an earlier version before starting the first upgraded instance, then start the workers on this version. Do not run old and new workers side by side: an old worker can still settle a retry that a new worker has claimed. To roll back, stop the new workers before starting old ones. There are no Prisma migrations in this release.

## [1.4.1] - 2026-11-10

### Fixed

- Redact provider error details from review failures and logs while retaining safe diagnostics.
- Start the review summary publication timeout after acquiring the pull-request lock, while respecting the transaction deadline.
- Honor the configured Qdrant API key in application and maintenance clients.
- Stop fetching later repository file batches when GitHub continues to deny blob requests after a retry.
- Keep provider error details out of Ask Mergwell, CLI, GitHub Action and review failure messages. Authentication guidance now appears only when the organization's own API key is rejected.
- Remove sensitive request data from Sentry error events, breadcrumbs, trace envelopes and spans.
- Recheck repository state and permissions under a lock before a repository transfer commits.
- Stop community reviews and local-index uploads from starting on, or saving results to, a repository that has since changed organization or identity.
- Clear the stored GitHub token when a community review job finishes or expires.
- A corrupt API key for one provider no longer blocks requests that use a different provider.

### Changed

- Add a privacy-safe last indexing milestone to worker-deadline diagnostics.

## [1.4.0] - 2026-11-04

### Added

- Record CLI and GitHub Action review activity to improve product analytics.

### Fixed

- Cancelled indexing stops waiting for or starting another Qdrant vector upsert retry; an already dispatched write may still finish.
- Indexing that supplies a cancellation signal interrupts an in-flight Qdrant collection lookup and does not start collection setup after a cancelled lookup. Creation already underway may still finish.
- Chat requests reject malformed JSON and invalid input types before database access.
- GitHub repository indexing now times out stalled blob downloads, including after response headers arrive.
- Cancelling indexing now interrupts GitHub blob rate-limit retry waits.
- GitHub indexing now interrupts installation-token requests and retry waits when an indexing cancellation signal is available.
- When a cancellation signal is available, full repository indexing interrupts in-flight OpenAI and Ollama embedding requests and stops later batches. Provider-side work or charges may still continue.

### Upgrade notes

- Apply the `20261022120000_external_review_activity` migration before starting 1.4.0 web instances. CLI and authenticated GitHub Action review activity missed before the migration is not recovered.

## [1.3.3] - 2026-10-21

### Fixed

- Unreachable Forgejo instances now return a connection error without escaping the request handler.

## [1.3.2] - 2026-10-19

### Fixed

- Report terminal background review and repository indexing failures to Sentry with safe diagnostic context, so handled provider failures are visible to operators. See [background error triage](docs/background-error-triage.md) for incident exclusions and operator verification.

### Upgrade notes

- No database migrations or Slack configuration changes. Update web and review workers together.

## [1.3.1] - 2026-10-17

### Fixed

- Keep the auto-reload switch aligned with saved billing settings after a refresh, while preserving unsaved drafts during card setup.
- Show saved auto-reload status and unsaved changes clearly. Prevent editing the switch or amounts while settings are being saved.

### Upgrade notes

- No database migrations or billing configuration changes. Update web and review workers; existing auto-reload preferences remain unchanged.

## [1.3.0] - 2026-10-16

### Added

- Record how new accounts and organizations were created to improve onboarding analytics. Historical or uncertain provenance stays unknown.
- Track review attempts and distinguish published, incomplete, failed and superseded outcomes.

### Fixed

- Keep superseded large-review attempts from appearing as successfully completed reviews.
- Index account and invitation lookups used during signup to avoid scanning growing tables.

### Upgrade notes

- Apply the three additive creation-provenance, review-outcome and lookup-index migrations before updating web and review workers. No historical records are backfilled.
- The restricted analytics repository view can now expose the first verified index timestamp. Applying the view update and refreshing PostHog discovery remain separate operator actions; this application rollout does not change analytics schedules or access.
- Rolling back the application image to 1.2.17 is compatible with the additive schema. Retain the new tables, columns and indexes.

## [1.2.17] - 2026-10-14

### Fixed

- Preserve the first verified successful repository index date across later reindexing.
- Failed, cancelled, partial and empty indexing runs no longer establish a first successful index date. Older unverified dates remain unknown.
- Prevent superseded indexing attempts and older workers from overwriting or deleting a replacement index during deployment.
- Keep existing CLI uploads working; clients using verified upload batches can establish the first successful index date.

### Upgrade notes

- Apply the three additive repository-index migrations before updating web and review workers. No historical dates are backfilled.
- Retain existing vector data during the upgrade. Downgrading to a pre-generation release requires draining indexing work and rebuilding affected indexes; a binary downgrade alone does not restore current index coverage.
- Existing analytics connectors, schedules and credentials stay unchanged. Exporting the new milestone into reporting views remains a separate change.

## [1.2.16] - 2026-10-10

### Fixed

- Blog pages and search suggestions reject malformed, repeated or oversized query parameters; invalid page numbers no longer reach the database.
- Organization member updates reject malformed or oversized JSON, and billing history pagination and repository indexing actions reject invalid arguments before database access.

### Improved

- Vendor console access supports explicit grants and revocation independently of organization permissions.
- Product analytics setup includes restricted reporting views and a documented activation funnel.

### Upgrade notes

- Apply the two additive user-access migrations introduced since 1.2.15 before updating web and review workers. Explicit revocation overrides bootstrap console access.
- No provider credential changes or automatic retries of earlier requests. Existing analytics connectors and schedules do not need to be recreated.

## [1.2.15] - 2026-10-06

### Fixed

- Malformed API requests, settings forms and repository, knowledge, timeline and model-search action arguments are rejected before database writes or provider calls.
- Timeline queries and knowledge audit/enhancement actions verify organization membership at their server entry points.
- Repository review settings accept the Low inline severity option shown in the form.
- GitLab connections show useful recovery guidance when the provider is unreachable or returns an invalid response, preserving an existing connection.
- Dependency analysis closes its response stream once and safely handles a disconnected client while saving completed results.
- The self-hosting configuration generator creates fresh secrets in your browser after the page loads, preventing hydration mismatches. Copy is available once both keys are ready.

### Improved

- Browser error reporting filters a narrowly identified injected MetaMask error chain while retaining application errors and uncertain cases.

### Upgrade notes

- No database or configuration changes from 1.2.14. Update all web instances and review workers, then verify health and version. This release does not change provider credentials or retry previous operations.

## [1.2.14] - 2026-09-30

### Fixed

- GitHub reviews now recognize verified empty added files instead of reporting them as missing review input.
- Inline findings attach only to source lines within diff hunks. Empty files and diff metadata no longer create invalid comment locations.

### Upgrade notes

- No database or configuration changes from 1.2.13. Update all web instances and review workers. Existing review attempts stay unchanged; retry an affected pull request after the rollout completes.

## [1.2.13] - 2026-09-29

### Improved

- Mergwell now uses the green mascot and Geist typography across the website, sign-in pages, docs, and app. Buttons and navigation share the new palette, with separate colours for light and dark themes.
- Updated browser and home-screen icons, link previews, and the brand page with the approved artwork and downloads.

### Upgrade notes

- No database or configuration changes from 1.2.12. Update the application image as usual.

## [1.2.12] - 2026-09-29

### Added

- Choose Claude Sonnet 5.5 for reviews and chat. Existing defaults and pinned models stay unchanged.

### Improved

- The pricing guide lists Sonnet 5.5 usage and cache costs. It also clarifies that your own API keys cover only requests routed through those keys; other platform usage still consumes credits.

### Upgrade notes

- For upgrades from 1.2.11, verify that no earlier migrations are pending. Deploy 1.2.12 to every web instance and review worker, wait until all are healthy, and retire the older instances. Then run `bunx prisma migrate deploy` from `packages/db` in a checkout of the `v1.2.12` tag. The only new migration inserts the Sonnet 5.5 catalog entry. For older releases, check and apply prerequisite schema migrations before following this sequence.

## [1.2.11] - 2026-09-28

### Fixed
- Review instructions require three-column score tables and escaped literal pipes in notes, including code spans. Strict validation still rejects malformed output; existing unassessed attempts remain unchanged.

## [1.2.10] - 2026-09-28

### Fixed
- Review score tables accept escaped Markdown pipes and unambiguous spacing around score slashes while preserving validation guards. Rejected responses retain bounded structural diagnostics without raw output; earlier unassessed attempts remain unchanged.

## [1.2.9] - 2026-09-27

### Added
- Authorized operators can preview and run a bounded, read-only processor cash audit against retained ledger evidence. Explicit approval, fresh binding checks and durable records keep each run traceable without replaying payments or refunds.

### Upgrade notes
- No database migration or configuration change is required. Audits do not run automatically after upgrade. Receipt agreement, retained-ledger coverage and upstream completeness remain separate; upstream completeness stays unknown. Real processor observation still requires a separately approved run.

## [1.2.8] - 2026-09-27

### Fixed
- Refunds that finish after a pending state can now update the credit balance through the individual refund completion webhook, with duplicate and ownership checks preserved.

### Added
- A bounded operator cash-audit tool compares supplied processor observations with retained ledger evidence and reports coverage gaps separately from receipt agreement. Supplied observations do not establish upstream completeness, which remains unknown even when receipts agree.

### Upgrade notes
- No database migration is required. Completion delivery requires the existing Stripe webhook destination to subscribe to `refund.updated`. That hosted subscription is currently absent and separately held; activating it is outside this application release's authorization. Application deployment does not change that subscription. This release does not replay historical events or run cash audits automatically.

## [1.2.7] - 2026-09-26

### Improved
- Anthropic and OpenAI reuse stable prompt instructions more effectively while preserving conversation history and free switching between models and providers.
- Cache cost estimates and new usage charges account for provider-specific token counters, cache prices and streaming cache duration.

### Fixed
- OpenAI-compatible provider requests safely handle malformed Unicode without changing valid characters.
- Review assessment accepts supported heading formats and counts the overall score only from the score table.

### Configuration
- Review output budgets can be configured with `OCTOPUS_REVIEW_MAX_TOKENS`; the default remains 8,192 tokens.

### Upgrade notes
- No database migration or configuration change is required. Existing charged usage and ledger history remain unchanged.

## [1.2.6] - 2026-09-25

### Added
- Claude Opus 5.5 is available as an opt-in review model with native structured JSON output. Existing defaults and pinned models remain unchanged.
- Automatic [model discovery](docs/model-discovery.md) saves provider catalog results and failures for administrator review.

### Upgrade notes
- Apply the additive Opus 5.5 catalog and discovery-cache migration before updating the application and workers.

## [1.2.5] - 2026-09-22

### Improved
- Authorized operators can retain cash-delivery reconciliation snapshots and compare existing payment and refund receipts without replaying events. Missing or unresolved records remain visible as gaps.

### Upgrade notes
- Apply the additive retained-cash observation migration before rollout. Operator observation requires a separately verified source and project binding; this release starts no observation or collection job.

## [1.2.4] - 2026-09-20

### Improved
- The dashboard now guides one repository from connection and readiness through opening a pull request to its first completed review. Automatic indexing and analysis appear as preparation progress; manual preparation is optional.
- Integration cards distinguish authorized access, repository sync and webhook setup, with provider-specific checks and repair instructions.

### Fixed
- Auto Review displays the saved setting and remains editable during preparation. Indexing no longer turns a disabled setting back on.
- Failed indexing, cancellation and sync actions keep their error messages visible. Recovery links open the correct Git provider settings.
- Webhook setup checks existing repositories and preserves organization ownership and signing secrets when retrying setup.

### Upgrade notes
- Apply the additive integration setup-status and first-review completion migrations before updating review workers and the web application. Existing connections initially show unchecked setup until their next sync. The first-review milestone uses newly confirmed publication; historical reports are not backfilled. Refresh indexed help content after deployment.

## [1.2.3] - 2026-09-20

### Added
- Setup guides for Codex, OpenCode, Hermes Agent, OpenClaw, Cursor and Claude Code, with a shared downloadable Mergwell skill and checks for the agent's actual execution environment.
- A footer banner inviting visitors to star Mergwell on GitHub and support the project.

### Fixed
- Corrected Claude plugin marketplace, installation and token setup instructions. CLI skill commands now match the published native binary, and review requests are clearly distinguished from completed reviews.
- Removed the footer's "Powered by Claude" attribution.

## [1.2.2] - 2026-09-20

### Improved
- Forgejo's private Cloud setup now explains where to get and run the connector, with direct setup links, separate token instructions, copyable commands and clear checks for each step. Certificate and recovery guidance is grouped into expandable sections.

### Fixed
- Forgejo webhook instructions now name the actual event selections for pull request changes, new commits and review commands. Repository setup accounts for indexing that starts automatically and Auto Review already being enabled.

## [1.2.1] - 2026-09-20

### Fixed
- Clarified the homepage Cloud card: Mergwell is hosted for you, while private LAN/VPN Forgejo instances need a local connector.

## [1.2.0] - 2026-09-19

### Added
- Mergwell Cloud can review repositories on private LAN/VPN Forgejo instances through a local outbound connector. Forgejo stays private and its personal access token stays on your machine. Both Forgejo and the connector need outbound HTTPS access to Cloud; code and review context are processed by Mergwell Cloud and configured AI services.
- Choose clearly separated Forgejo setup paths: [Cloud + public HTTPS](https://octopus-review.ai/docs/integrations#forgejo-cloud-public), [Cloud + private LAN/VPN with a connector](https://octopus-review.ai/docs/integrations#forgejo-cloud-private), or [self-hosted Mergwell + direct private access](https://octopus-review.ai/docs/integrations#forgejo-self-hosted). The website, onboarding emails and help content use the same distinction.
- Connector settings show connection status and support token rotation and disconnection. An uncertain Forgejo write pauses the connector until an administrator checks the result and resumes it.

### Upgrade notes
- Apply the additive connector schema and guarded email-template migrations before updating the web application and review workers. Customized email bodies and delivery settings remain unchanged. Refresh indexed help content after deployment.

## [1.1.1] - 2026-09-19

### Fixed
- Recognize Stripe `pyr_` refunds when delivering cash conversions to Unified Ads, preserving individual refund IDs and original-payment validation. Previously blocked deliveries still require deliberate recovery.
- Add an authenticated preview and guarded retry for refunds blocked before transport by reference validation; reuse the delivered original purchase without replaying it or changing credits.

## [1.1.0] - 2026-09-19

### Added
- Connect self-hosted Forgejo repositories with a personal access token and signed webhooks. Mergwell can sync repositories, review pull requests, post comments and publish commit statuses.
- Self-hosted Mergwell can reach private LAN or VPN Forgejo instances through an explicit HTTPS-origin allowlist, with verified TLS and support for trusted internal certificate authorities. See the [Forgejo setup guide](https://octopus-review.ai/docs/integrations#forgejo).
- Forgejo setup is included in the dashboard, marketing pages, help content and onboarding emails.

### Upgrade notes
- Apply both Forgejo database migrations before updating the web application and review workers. The email migration updates untouched system-template defaults and preserves customized bodies and delivery settings. Refresh indexed help content after deployment; see the [content audit](docs/plans/forgejo-content-audit.md).

## [1.0.161] - 2026-09-19

### Fixed
- Saving with auto-reload enabled and no saved payment method now opens Add card. See [Credits & Billing](/docs/pricing) for the card setup and settings save flow.

## [1.0.160] - 2026-09-19

### Fixed
- Consented visit collection now waits briefly for Redis to connect after startup, avoiding temporary rejections while preserving rate limits and outage protection.

## [1.0.159] - 2026-09-17

### Added
- Choose usage analytics and advertising measurement separately, and change or withdraw optional consent from Privacy choices.
- Operators: optional consented visitor and verified signup/payment attribution in Unified Ads, with durable retries and unchanged sales/refund identities and currencies. Apply both additive tracking migrations and agree the LIVE enrollment and new-events cutoff before activation; see [setup and rollback](docs/unified-ads-tracking.md).

## [1.0.158] - 2026-09-15

### Added
- Operators: optional hosted delivery of registrations, Stripe-confirmed cash payments and successful individual refunds to Unified Ads, with durable retries and separate TEST/LIVE sources. Apply the additive marketing conversion migration before enabling delivery; see [setup and limits](docs/unified-ads-conversions.md). Receiver totals are observed product events; ad attribution and ad-network forwarding are separate capabilities.

### Fixed
- Native CLI 0.5.1 finishes writing onboarding JSON before it exits, so coding agents receive complete onboarding results when capturing output through a pipe.

## [1.0.157] - 2026-09-12

### Added
- Native CLI 0.6.0 signs in once as a user. Use `octp org list --json` and per-command `--org <slug|id>` across current memberships; repository setup infers a unique organisation or returns choices before starting work.
- CLI browser approval no longer asks new user sessions to select an organisation. Sessions expire after 30 days; logout, revocation and membership removal invalidate derived organisation access. Existing organisation tokens and legacy device clients remain supported.
- Operators: apply the additive `20260912005000_cli_user_sessions` migration through the normal backup/migration/deploy gates before publishing CLI 0.6.0. The previous app remains compatible with the expanded schema.

## [1.0.156] - 2026-09-12

### Fixed
- CLI onboarding reuses the active repository when an inactive historical record shares its GitHub name, avoiding a failed connection or an unnecessary access prompt. Dismissed-only repositories remain dismissed. No database migration is required.

## [1.0.155] - 2026-09-11

### Fixed
- GitHub summaries now offer one Review history link to a readable page with saved results, dates and commits. JSON is an explicit download; existing record links open the readable page in browsers.
- Removed blanket sign-in and organisation-access notices from summary comments. Actual access checks remain on the review page and exports.
- Operators: immutable records, coverage, scores and tenant boundaries are preserved. React is aligned with the existing React DOM patch version for server rendering. No database migration is required.

## [1.0.154] - 2026-09-11

### Fixed
- GitHub review summaries escape literal pipes in supported prose code spans for strict evidence readers; see the [publication contract and limits](docs/review-coverage.md#limits-and-follow-up-work). No database migration is required.

## [1.0.153] - 2026-09-11

### Added
- Give your coding AI a copyable homepage prompt to install octp and connect, index and analyse the GitHub repository in your current project. You approve sign-in and GitHub access using direct links; the AI continues setup through the CLI.
- Native CLI 0.5.0 adds `octp onboard --agent --json` with resumable server status and explicit next actions. Existing CLI installers remain available.

## [1.0.152] - 2026-09-11

### Fixed
- Compact review summaries use plain record links and a short history list that strict evidence readers can consume. Invalid assessments remain unscored.
- Operators: publication recovery still recognizes existing summary references; archived attempts and current-head publication checks are unchanged. No database migration is required.
- Clarified where review explanations belong so re-review commentary does not follow the findings count table without a section heading. Invalid or inconsistent assessments still receive no overall score.

## [1.0.151] - 2026-09-11

### Added
- Eligible oversized reviews can supply the complete diff when the selected model's measured input, output, cost and execution limits allow it. Explicit input limits remain in effect; counting alone never produces a score.
- Operators: see [measured complete review admission](docs/measured-review-capacity.md) for eligibility, limits, billing attribution and expiry handling. No database migration is required.

## [1.0.150] - 2026-09-11

### Fixed
- Incomplete reviews distinguish a deliberately withheld score from malformed output. A valid partial-input response stays unscored, while malformed findings and interrupted provider calls retain their own failure reasons.
- Operators: response validation is recorded independently from input coverage, actual request provenance and provider completion. Complete reviews still require a valid numeric assessment; input limits, exclusions and severity/confidence gates remain in effect. No database migration is required.

## [1.0.149] - 2026-09-11

### Fixed
- GitHub reviews recognize declared binary JPEG images, TTF/WOFF2 fonts and ZIP archives alongside PNGs. Coverage explicitly excludes these assets and states that their contents were not reviewed; archives are not opened or checked for safety. Supplied text remains eligible, including code that handles these assets.
- Operators: `github-binary-assets-v2` receipts bind the asset kind to verified declarations, file metadata and exact revisions. Historical PNG receipts retain their original policy and format. Input allowances and assessment gates remain in effect; text-budget omissions can still leave a review unassessed. No database migration is required.

## [1.0.148] - 2026-09-11

### Fixed
- GitHub reviews recover complete newly added text files when the files API omits their patch but the full diff contains it. Recovered content must match the file's exact Git blob hash.
- Operators: recovered patches use the existing acquisition and review allowances. Binary exclusions, provider selection and completeness gates are unchanged; oversized reviews can still remain unassessed. No database migration is required.

## [1.0.147] - 2026-09-11

### Fixed
- GitHub reviews show coverage totals and a link to the full record instead of listing every changed file in the PR conversation.
- GitHub re-reviews reuse the existing summary through queued, running and completed states, with links to the five latest saved reviews. Stale heads or review requests cannot replace the current summary; deleted summaries are recreated.
- Operators: the full coverage manifest and immutable attempt records remain unchanged. No database migration, input-budget or review-gate change is required.

## [1.0.146] - 2026-09-11

### Fixed
- Reviews: a standalone Conflict Risk advisory after the Findings Summary no longer invalidates an otherwise valid review. Invalid assessments explicitly distinguish complete input from an unassessed result and show no category or overall scores.
- Operators: response validation records a specific structural failure reason without retaining response excerpts. Complete changed-file input alone cannot pass the review check; malformed findings, missing request evidence and incomplete provider responses still fail. No database migration is required.
- Reviews: hosted PR reviewers receive the changed-file visibility manifest. Explicit unsupported claims about missing content in excluded files are withheld with a verification gap and no overall score, while unrelated parsed findings remain available.
- Operators: excluded-input containment preserves the original response digest and provider receipt, keeps eligible-input coverage independent, and fails assessment rather than inventing a passing score. This bounded English claim guard does not verify arbitrary paraphrases or unseen source; repository exclusions and all severity/confidence settings remain unchanged.

## [1.0.145] - 2026-09-11

### Fixed
- Reviews: feedback-based suppression now checks semantic similarity, preventing search ranking alone from hiding a finding.
- Operators: feedback matching keeps the existing repository/organization scope and strict cosine threshold above 0.80. No database migration or reindex is required; failed or invalid feedback lookups retain findings.

## [1.0.144] - 2026-09-11

### Fixed
- GitHub reviews can assess accompanying text when an added or modified PNG has a validated provider binary declaration. Coverage lists those images as excluded and not reviewed; missing source patches and incomplete model assessments still block a complete result.

## [1.0.143] - 2026-09-11

### Fixed
- Reviews: moderately large PRs can supply up to 350,000 changed-source characters by default. Retrying an incomplete assessment performs a full review, retaining findings in previously omitted files and at previously commented locations.
- Operators: follow-up restrictions now require complete evidence from the preceding review request; missing or stale evidence retains full assessment. Explicit input-limit overrides and coverage/assessment gates remain in effect.

## [1.0.142] - 2026-09-11

### Fixed
- Review coverage tables now use ordinary Markdown instead of HTML. Attempt URLs and revision details remain visible, including in shortened GitHub comments and retries of older report formats.

## [1.0.141] - 2026-09-11

### Fixed
- Large pull requests now retain a complete changed-file inventory, prioritize source files, and explicitly report omitted or partial coverage. Incomplete coverage or unfinished model responses no longer receive a passing overall review score.
- Review reports preserve findings and revision details through formatting and comment-size limits. Older reviews and delayed retries cannot replace a newer review result.

### Added
- Authenticated, organization-scoped review-attempt downloads retain immutable coverage and assessment evidence for troubleshooting.

## [1.0.140] - 2026-09-09

### Fixed
- A repository's first pull request now waits for repository analysis even when automatic discovery has already finished indexing. Concurrent first reviews share the analysis, and waiting reviews retry automatically.

## [1.0.139] - 2026-09-09

### Fixed
- New GitHub repositories now start indexing automatically after connection or discovery. A first pull request also recovers a repository missed by its creation webhook.
- Pull requests against an empty initial branch can now be reviewed. GitHub's empty-tree response is no longer reported as a missing branch, while access and invalid-branch errors remain actionable.
- Empty repositories are checked again after code is pushed, and abandoned indexing jobs recover during repository discovery.

## [1.0.138] - 2026-09-05

### Changed
- `octp onboard`: the sign-in step opens the approval page in your browser (Enter opens it again, Esc goes back) and the sign-in choice reads "Cloud (Mergwell hosted)". On Cloud the review-model step offers "Use org default" first, since Cloud reviews follow the organization's model setting; a provider picked here only overrides local `octp review` runs. Ollama (local) is offered only for self-hosted instances and unreleased providers are no longer listed. The model catalogue matches the current Cloud catalog (default Claude Opus 5; GPT-6 Astra and GPT-5.3 Codex for OpenAI).

### Added
- `GET /api/cli/models`: the organization's effective review model (provider, model, whether it is the platform default, which providers have an org API key), used by the CLI wizard for display.

### Fixed
- `octp onboard` no longer prints a React "Cannot update a component while rendering a different component" warning when no provider is selected.

## [1.0.137] - 2026-09-05

### Added
- The pricing page carries a Product and Offer schema (free to start, usage billed at 2x provider list price), and the blog index lists its posts as structured data.

## [1.0.136] - 2026-09-04

### Added
- Documentation pages (About, Pricing, Integrations, CLI, GitHub Action) now carry WebPage and breadcrumb structured data linked to the Mergwell organization entity. The pricing table lists Grok 4.6 and Kimi K3 (via OpenRouter), and three docs headings are phrased as the questions people ask.
- AI search readiness: `/llms-full.txt` (full documentation text, generated from the same corpus as Ask Mergwell), an Organization schema with our public profiles on every marketing page, a Blog schema on the blog index, and explicit robots rules for ChatGPT search and Bing. `/llms.txt` now lists every supported AI vendor, the GitHub Action, CLI, MCP plugin and blog.

### Fixed
- The About page, FAQ and homepage said reviews run on "Claude and OpenAI" or "Claude, OpenAI, Gemini or Qwen"; they now name all supported vendors, including Grok and OpenRouter.

## [1.0.135] - 2026-09-04

### Added
- GPT-6 Astra (OpenAI, released 3 September) can be chosen as the review model on Mergwell Cloud or with your own OpenAI key. Listed on the pricing page at OpenAI's $10 / $50 per million tokens; the Cloud default stays Claude Opus 5.

## [1.0.134] - 2026-09-04

### Fixed
- Connecting GitHub on Mergwell Cloud failed for every new organization since 1.0.90 (1 August). That release added a verification step to the GitHub install that needs the GitHub App's client credentials, and production never received them. The credentials are in place; the server now refuses to start on Mergwell Cloud without them, the message shown to customers no longer contains self-host setup instructions, failed connect attempts are recorded with the user and organization, and an installation held by a deleted organization is released instead of blocking a new one. Affected users can connect by clicking Install GitHub App again.

## [1.0.133] - 2026-09-03

### Added
- Automatic repository discovery: new repositories in connected GitHub, GitLab and Bitbucket accounts are added without clicking Sync. GitHub repositories appear within seconds through the new `repository` webhook event; an hourly sweep (`REPO_DISCOVERY_CRON`, default `17 * * * *`, `off` to disable) covers every provider, and GitLab projects created after connecting now get synced and hooked. Organizations can opt out under Settings → Reviews. Freshly added repositories carry a "New" badge for a week and the list refreshes live. Existing GitHub Apps need the **Repository** event ticked once under "Subscribe to events".

## [1.0.132] - 2026-09-03

### Fixed
- Sign-ups from `firegameplay.com`, the sixth domain used by the September sign-up farm, are refused. Operators can now block further domains without a release: set `SIGNUP_BLOCKED_DOMAINS` to a comma-separated list and they are refused at signup, subdomains included.

## [1.0.131] - 2026-09-03

### Added
- Sign-ups are now capped per network: at most 5 new accounts per IP address and 15 per IPv4 /24 in any 24-hour window. Blocked attempts get a clear "try again tomorrow or contact support" message and an audit entry. Self-hosters behind a shared NAT can raise the caps with `SIGNUP_MAX_PER_IP_DAY` / `SIGNUP_MAX_PER_SUBNET_DAY` or switch the cap off with `SIGNUP_VELOCITY_CAP=off`.
- API tokens now require an account in good standing. Accounts whose device is shared across many sign-ups, or whose organization was scored as high risk at sign-up, cannot mint tokens until the organization shows real use (a connected repository, a purchase, a paid plan or its own provider key), and tokens already minted by such organizations stop authenticating with a 403 that says why.

### Changed
- The welcome credit for accounts that signed up with a magic link (no GitHub, GitLab or Bitbucket login) is now granted when the first repository is connected, not at sign-up. Accounts that signed in with a provider are unaffected. The repositories page tells pending accounts what unlocks the credit.

### Fixed
- Sign-ups from the email domain families used by the September sign-up farm are refused as disposable addresses.

## [1.0.130] - 2026-09-02

### Added
- Qwen3.8-Max now shows up everywhere the other review models do: the pricing page ($2 input / $6 output per 1M tokens at Alibaba's list price), the FAQ and getting-started docs, Ask Mergwell, the sub-processor list (Alibaba Cloud, Singapore region) and the terms. A launch post explains what it costs and when to pick it over your default.

## [1.0.129] - 2026-09-02

### Added
- Alibaba Cloud Model Studio as a review provider: Qwen models (starting with `qwen3.8-max-0902`, $2/$6 per 1M tokens) via the OpenAI-compatible DashScope endpoint, with per-organization BYOK, `DASHSCOPE_API_KEY` as the platform key and `DASHSCOPE_BASE_URL` to select the China endpoint. Thinking mode follows the model default and can be switched off per call.

### Changed
- New native CLI release: `octp` 0.3.0 — re-run the installer to pick it up. The binary now ships the current model catalog (Claude Fable 5 max tier; Claude Opus 4.8 replaces 4.6), and the repository wizard opens the signed GitHub App install flow.

### Fixed
- `octp update` compares against the installed version correctly. The previous binary always believed it was 0.1.0, so it kept offering an upgrade you already had.
- The local repository index that `octp` builds no longer follows symlinks or reads files outside the repository, so a checkout cannot make the CLI read files from elsewhere on your machine.

## [1.0.128] - 2026-09-02

### Fixed
- The review comment's `Last reviewed commit:` line is now written from the pull request's recorded head SHA (full 40 characters) instead of whatever the model wrote; re-reviews sometimes emitted the 7-character form, which merge gates that bind a review to an exact commit reject as malformed.

## [1.0.127] - 2026-09-02

### Fixed
- The native CLI installer (`curl -fsSL https://octopus-review.ai/install.sh | bash` and the PowerShell equivalent) works again. It only looked at the 30 most recent GitHub releases when resolving the latest `octp` build, and platform releases had pushed the CLI release out of that window, so every install failed with no error message. The lookup now walks the release list, skips draft and prerelease builds correctly, fails with a clear message when something is wrong, and is checked daily in CI against the live API.

## [1.0.126] - 2026-09-02

### Fixed
- Triggering a review from the CLI or the editor plugin (`octopus_review_pr`) on a pull request whose author is blocked, whose organization has reviews paused, or which is already being reviewed now returns that reason (HTTP 422 / 409) instead of "Review started".
- Pricing docs said a 20% platform fee is applied on top of provider costs. Mergwell Cloud bills usage at 2x the provider's list price; the docs and the pricing page now say so.

### Changed
- Internal helper calls (finding validation, feedback classification, blog SEO metadata) and the self-host default review model now use Claude Sonnet 5 ($2/$10) instead of Sonnet 4.6 ($3/$15). These short JSON calls run with thinking off, so Sonnet 5's adaptive-thinking default can't eat their small token budgets. Sonnet 5 and Fable 5.1 are also in the self-host catalog seed, the pricing page and the docs.

## [1.0.125] - 2026-09-01

### Fixed
- Merge-time indexing now applies the same rules as a full reindex: files over 100 KB and paths listed in `.octopusignore` no longer slip into the index when a merged pull request touches them. Until now, what Mergwell knew about such files depended on which indexing path had run last.
- CLI chat (`octopus repo chat` and the `octopus_ask` MCP tool) now gives the model the relevant past review comments alongside code and knowledge. Those results were already being retrieved but never reached the answer.
- Repository file counts ("Files: indexed / total") no longer include directories, so the total matches the number of files actually in the repository.

## [1.0.124] - 2026-09-01

### Changed
- The Mergwell Cloud default review model is now Claude Opus 5 (same $5/$25 price as Opus 4.8, which stays available). Organizations and repositories with an explicit model pin are unaffected. Claude Sonnet 4.6 is retired from the catalog; anything that pointed at it now uses Claude Sonnet 5 ($2/$10).

## [1.0.123] - 2026-09-01

### Added
- Claude Fable 5.1 (`claude-fable-5-1`) is available as an opt-in review model at $10/$50 per 1M tokens, the same price as Fable 5. The platform default is unchanged (Opus 4.8). Listed on the pricing page and in the docs; fallback pricing added so usage never bills at $0.

## [1.0.122] - 2026-08-30

### Fixed
- Review scores now stay consistent with the findings a review reports: when a review surfaces no blocking issues, it no longer posts a below-passing score with nothing to act on. This previously could keep a pull request under a 4+/5 quality gate even after every finding had been addressed on a re-review.

## [1.0.121] - 2026-08-21

## [1.0.120] - 2026-08-21

### Added
- A new page at octopus-review.ai/editor introduces the Mergwell editor plugin for Cursor and Claude Code, with a plain-language walkthrough of how it reviews your code without leaving your editor.

## [1.0.119] - 2026-08-20

### Changed
- When a review is blocked because an organization is out of credits, the pull request comment now links straight to billing, so you can top up and resume reviews in one click.
- New workspaces open on a single "connect your code" step instead of an empty dashboard, and the repositories page now has a connect button when it's empty.
- If Mergwell loses access to your GitHub repositories (for example when the app is uninstalled), the dashboard now shows a clear prompt to reconnect and resume reviews.

## [1.0.118] - 2026-08-14

## [1.0.117] - 2026-08-14

## [1.0.116] - 2026-08-14

## [1.0.115] - 2026-08-14

## [1.0.114] - 2026-08-13

## [1.0.113] - 2026-08-13

### Changed
- Retired the older Opus 4.6 and 4.7 models from the review-model list and re-ordered the Settings model dropdown newest-first. Organizations and repositories still set to a retired model are moved to Opus 4.8.

## [1.0.112] - 2026-08-13

### Security
- Updated dependencies to patch known vulnerabilities — better-auth, Next.js (Server Action SSRF/DoS), convict (via cohere-ai), and mermaid — clearing all critical advisories. Moved the shadcn CLI to dev dependencies where it belongs.

## [1.0.111] - 2026-08-13

## [1.0.110] - 2026-08-10

### Added
- Billing now shows monthly AI usage, the configured spend limit, remaining allowance, reset date, current credit balance, and auto-reload status in one responsive overview.

### Fixed
- Auto-reload can now be turned off reliably, ignores refund deductions, prevents concurrent duplicate charges, and recovers interrupted charges through Stripe webhooks and scheduled reconciliation.
- Existing auto-reload settings are paused once during the durable-payment upgrade; owners must review and re-enable them from Billing after deployment.

## [1.0.109] - 2026-08-10

## [1.0.108] - 2026-08-10

### Fixed
- The Purchase Credits dialog now shows which saved card will be charged, and the bonus percentage on the selected amount is legible again (it was green-on-green when highlighted).

## [1.0.107] - 2026-08-09

### Added
- Buying credits now earns a volume bonus: a $100 top-up lands $150 in credit, and larger top-ups earn more (up to 70%). A "Buy Credits" shortcut now sits on the dashboard, and the amount you'll receive — bonus included — is shown before you pay.

## [1.0.106] - 2026-08-09

### Security
- Banned accounts can no longer sign back in: session creation is now blocked at the auth layer for banned users (attempts are audit-logged), and the chat API additionally rejects any session issued before a ban. Previously a ban only blocked web pages, so a banned user could re-authenticate and keep calling API endpoints.
- Chat endpoints now stay on topic and on budget: a lightweight classifier turns away requests unrelated to software work (kill switch: `CHAT_SCOPE_GUARD=off`), and organizations that have never purchased credits get a daily chat spending cap (`CHAT_FREE_DAILY_CAP_USD`, default $2). Together these shut down use of the chat API as a free general-purpose LLM proxy.

## [1.0.105] - 2026-08-09

### Security
- Self-hosted AWS deployments now run Redis (ElastiCache) with authentication and least-privilege ACLs, rolled out through a staged, health-gated cutover. The app connects compatibly with restricted (auth-only) Redis users and cleans up stale presence entries more reliably.

## [1.0.104] - 2026-08-09

### Security
- AWS self-hosted deployments now support a staged managed origin-TLS boundary using an Application Load Balancer, an operator-provisioned ACM certificate, and explicit operator-maintained trusted-edge IPv4 ranges. The documented `preflight` to `enforced` cutover is health-gated and keeps rollback ordering explicit. This repository change does not alter the current WDC/datacenter deployment or cut over production traffic; Full (strict), database/migration compatibility, and the intended application image must be verified separately before an operator changes traffic.

## [1.0.103] - 2026-08-09

### Security
- AWS Terraform deployments no longer keep application or database secret values in Terraform state or EC2 user data. Operators pre-provision one Secrets Manager application secret, RDS manages its own master password, and the instance fetches values at runtime with exact Secrets Manager and KMS permissions, writing them atomically to a root-only environment file. A five-minute refresh is transactional and health-gated: it preserves the existing `OCTOPUS_DATA_KEY`, keeps current database credentials working after RDS rotation, and retries safely after partial failures. Existing stacks upgrade through a documented preflight stage before the enforced cutover; Docker Compose 2.30.0 or newer is required.

## [1.0.102] - 2026-08-08

### Security
- AWS Terraform deployments now require an encrypted S3 backend with native state locking. A new bootstrap root provisions the versioned, private, KMS-encrypted bucket and generates account-pinned configuration plus least-privilege operator IAM; existing local state has a workspace-safe migration runbook. Common saved-plan filenames are ignored because plans can retain secrets. The HTTPS guide now correctly requires origin TLS before Cloudflare Full or Full (strict).

## [1.0.101] - 2026-08-06

### Fixed
- Reviews interrupted by a server restart or timeout used to hang in "reviewing" with no error. They're now caught automatically: recent ones retry on their own, and older ones are marked failed with a note so you can re-trigger with a push or an @octopus mention.

## [1.0.100] - 2026-08-06

## [1.0.99] - 2026-08-06

### Fixed
- Mentioning the reviewer now points to `@octopus-review`, which links to the Mergwell bot on GitHub — a bare `@octopus` linked to an unrelated account. Existing `@octopus` mentions still trigger a review.

## [1.0.98] - 2026-08-05

### Added
- Self-hosted deployments can now enable Sentry error, performance, and session-replay monitoring by setting `SENTRY_DSN` (and optionally `NEXT_PUBLIC_SENTRY_DSN` for browser capture). Session replay masks all text, inputs, and media, and error events are scrubbed for selected sensitive fields; Sentry stays fully disabled when no DSN is configured.

## [1.0.97] - 2026-08-05

### Security
- AWS Terraform deployments now identify the application with a dedicated data-access security group, so RDS and optional Redis no longer trust every workload in the VPC. Existing stacks have a documented two-stage cutover that attaches the identity before removing legacy CIDR ingress. SSH stays unreachable unless an operator both configures a key pair and explicitly supplies trusted CIDRs; internet-wide SSH CIDRs are rejected.

### Fixed
- Reviews skipped because an organization is out of credits now say exactly that and point to adding credits, instead of the confusing "monthly usage limit" message — the out-of-credits and monthly-cap cases are now clearly distinct.
- Organizations that bring their own API key for the provider their reviews actually use are no longer incorrectly blocked as "out of credits"; a single relevant provider key is enough (previously keys for all providers were required at once).
- Credit top-ups that fail for a reason other than the card — a temporary processing or configuration issue — no longer show a misleading "card was declined" message. Genuine card declines are still reported as declines.

## [1.0.96] - 2026-08-05

### Security
- Webhook tenant isolation is now enforced (previously shadow-mode observation only). GitHub repository events route solely through the signed installation ID and the organization-scoped repository lookup, and events whose repository does not belong to that installation's organization are dropped. GitLab webhooks authenticate the per-organization hook token before the request body is read and fail closed on unknown, ambiguous, inactive, or dismissed project mappings. GitHub delivery IDs and retry telemetry remain observation-only and never influence routing. No schema behavior change beyond a new index on the GitLab webhook token lookup.

## [1.0.95] - 2026-08-04

### Security
- Every GitHub App installation entry point — the dashboard "Grant Access" button, the indexing-log recovery link, and the hosted CLI's repo wizard — now starts from the server-signed `/api/github/install` route instead of linking straight to GitHub, so all installs carry the browser- and user-bound signed state. Starting an install while signed out resumes the install after login, and starting one before a GitHub App is configured redirects to the integrations settings page with an explanation instead of a raw API error. A repository-wide test now enforces that raw `github.com/apps/…` install URLs appear only in the two server-owned redirect routes.

## [1.0.94] - 2026-08-04

### Security
- Local agent API endpoints now treat the organization API token as the security boundary: a registered agent name held by an active token can no longer be taken over or acted on by a different token in the same organization, and task claims, results, and LLM-task completions are bound to the token that registered the agent. Deleting a token frees its agent names for reuse. Agents that intentionally share one token keep sharing authority — use separate tokens for separate boundaries.
- Agent task results larger than the 1 MiB transport limit are now rejected with HTTP 413 and the task is marked failed instead of staying stuck in a claimed state. Stored results remain capped at 50 KiB, now truncated to a bounded prefix that preserves the result's JSON type, and text is sanitized so PostgreSQL-incompatible characters can no longer poison result storage. Agent endpoints reject inputs containing PostgreSQL-invalid characters (NUL, lone surrogates) with HTTP 400 before any database access — registration and heartbeat names, repository lists, and machine info, plus `agentId` lookup keys and task id path parameters across all agent routes. Posting a result to a search task, or a completion to an LLM task, that is not in claimed state now returns HTTP 409 instead of an ownership error. Malformed JSON bodies on agent endpoints are rejected with an explicit HTTP 400 `Invalid request body` (413 stays reserved for oversized bodies), and agent registration stores omitted or explicit-null machine info as SQL `NULL` rather than a JSON null value.

## [1.0.93] - 2026-08-02

### Security
- GitHub webhook deliveries are now recorded in a signature-verified delivery ledger that cross-checks tenant routing in shadow mode — observation only, with no change to how reviews are dispatched. Only bounded metadata is stored (never payload content), retained 30 days by default; self-hosted deployments can tune this via `WEBHOOK_DELIVERY_RETENTION_DAYS`.

## [1.0.91] - 2026-08-01

### Security
- OAuth connect flows for Linear, Jira, and Bitbucket now bind the sign-in state to the browser and user that started it, closing a CSRF gap when connecting those integrations.

## [1.0.90] - 2026-08-01

### Security
- Security-hardening pass across integration and local trust boundaries: fixed an open redirect on the post-auth return path (including a control-character bypass), tightened cookie cleanup, and locked down CI token permissions.

## [1.0.89] - 2026-07-30

_Reviews now spend their budget on your code, not on generated files._

### Changed
- Generated files — dependency lockfiles, ORM migration snapshots, test snapshots, minified/bundled output, and anything your repo marks `linguist-generated` in `.gitattributes` — are excluded from review, so a large generated file can no longer crowd your hand-written changes out of the review. Excluded files are listed in the review summary.

## [1.0.88] - 2026-07-30

_Large pull requests now get reviewed in full._

### Changed
- Increased how much of a diff a review covers (~10×) and stopped silently truncating large diffs, so files further down a big PR are no longer skipped. When a diff is genuinely too large it now says so, instead of scoring a partial view. Tunable per deployment.

## [1.0.87] - 2026-07-30

_Self-hosting: create your GitHub App in one click._

### Added
- Self-hosted instances can create the required GitHub App automatically from Settings → Integrations. One button runs GitHub's App Manifest flow, stores the credentials, and takes you straight to installing it on your repositories — no more copying App ID, private key, and webhook secret into `.env` by hand. Create it under your account or a GitHub organization.

## [1.0.85] - 2026-07-29

_Review public open-source PRs without granting write access._

### Added
- New OSS bot-account review mode: a zero-permission GitHub Action notifies Mergwell, which reviews the pull request server-side and posts as a shared bot account. Because that bot is a non-collaborator, GitHub's own permissions make it comment-only — the guarantee security-conscious maintainers ask for, with no write token running in CI. Opt in per repository with a consent file.

## [1.0.80] - 2026-07-29

### Added
- Auto-review now skips draft pull requests and runs automatically when a PR is marked ready for review, so work-in-progress is no longer reviewed prematurely. A manual `@octopus` mention still reviews a draft on request.

### Changed
- The community daily-limit message now links to pricing, so hitting the limit points to a clear next step instead of a dead end.

## [1.0.79] - 2026-07-29

_Claude Opus 4.8 is the default reviewer, with a new reasoning-effort control._

### Added
- Reasoning effort for extended-thinking models (Fable, Opus 5) is now configurable platform-wide and per organization, so you can trade review depth against speed and cost.

### Changed
- The default review model is now Claude Opus 4.8.

## [1.0.62] - 2026-07-25

_Claude Opus 5 and Fable 5 are now selectable review models, and the Opus tier is now cheaper._

### Added
- Claude Opus 5 is available as an opt-in premium review model. Your default reviewer is unchanged; point a repository at Opus 5 in settings when you want a deeper read on a tricky change (gnarly concurrency, a security-sensitive change, a big refactor). Works with your own Anthropic key too.
- Claude Fable 5, Anthropic's frontier model, is available as the top opt-in tier for the most demanding reviews.

### Changed
- The Opus review tier now costs $5 / $25 per million tokens, down from $15 / $75, matching Anthropic's current Opus pricing. Opus 4.6 is replaced by Opus 4.8 in the model list.

## [1.0.58] - 2026-07-24

_A major upgrade to review quality — sharper, language-aware reviews with fewer false positives. On by default; no action needed._

### Added
- Reviews now learn from your team's past reviews of similar code, staying consistent with earlier decisions and no longer re-raising issues you have already settled
- Reviews now read each pull request's title and description and check the change against it — flagging changes that do not do what they claim, miss a stated requirement, or expand scope unexpectedly
- Built-in, language-aware rulepacks for TypeScript/JavaScript, Python, Go, Rust, Java, and Ruby, plus an always-on security pack covering the OWASP Top 10 and common CWE weaknesses, so reviews catch idiomatic and security issues rather than only generic ones
- Security findings now include the relevant CWE identifier where one applies

### Changed
- More accurate findings with fewer false positives: an adversarial validation step now challenges each finding and keeps only those backed by concrete evidence, and every finding — inline and in the summary — is held to the same standard
- Smarter context retrieval surfaces the most relevant code from across the entire pull request, not just the first part of large diffs
- Large pull requests now run through the full review-quality pipeline instead of a lighter path
- Routine changes (lockfiles, generated files, docs, tiny edits) use a lighter, faster model, and review prompts are cached for quicker repeat reviews on active repositories

## [1.0.26] - 2026-07-03

### Changed
- Login page now shows a product-highlights panel in place of the 3D scene, cutting time-to-first-paint on the login screen
- Documentation accuracy overhaul: self-hosting build/upgrade/migration steps, CLI command names, and the pricing table now match the shipped platform

### Fixed
- OAuth provider gate is evaluated per-request, so correctly configured providers no longer show "(not configured)"

## [1.0.25] - 2026-07-02

### Fixed
- OAuth provider gate was rendered at build time, which disabled all providers in production

## [1.0.24] - 2026-07-02

### Added
- Release pipeline builds a hosted-deploy image variant alongside the self-host image
- OCI `revision`/`version` image labels

## [1.0.23] - 2026-06-30

### Fixed
- Stripe billing hardening: pinned API version, self-healing customer records, and a webhook retry contract with idempotent per-refund accounting
- Release build fixes: build context, lockfile workspace, and registry auth

_Versions 1.0.20–1.0.22 were tagged but not published (release-pipeline repairs); their fixes ship in 1.0.23._

## [1.0.19] - 2026-06-16

### Added
- Robust JSON extraction with three-tier recovery for more reliable review parsing (#526)
- Anti-hallucination fields on every finding to reduce false positives (#525)
- Public roadmap, governance, contributor, and SOC 2 readiness docs (#524)

### Fixed
- Finding descriptions in the review summary table are no longer truncated (#515)
- Embedding vector dimension is now validated against the Qdrant collection (#521)
- Raised max_tokens floor and enabled streaming for always-thinking models (#523)
- Detailed findings are now stripped correctly across more comment shapes (#512)
- Self-hosted web container now receives the user .env via env_file (#520)
- All Anthropic text blocks are collected; empty responses now fail loudly (#522)
- Health and readiness probes are allowed through the auth middleware (#518)
- Prompt variable substitution now handles special characters safely (#517)
- Review dedup no longer crashes on null items and preserves non-Latin keywords (#516)

### Security
- Moved createOrgForUser out of a "use server" module so it is not exposed as a server action (#519)

## [1.0.18] - 2026-06-11

### Added
- Admins now have the same organization permissions as owners (#510)
- Health and readiness probes at /api/health and /api/ready (#470)
- Question/support issue template for GitHub (#439)

### Fixed
- PR comment bodies are truncated to avoid GitHub 422 errors on long reviews (#511)
- Review score table denominators are now always normalized to /5 (#509)
- GitLab webhook route is no longer blocked by auth middleware (#404)

### Changed
- Homepage title and meta reworked for AI code review positioning

### Security
- Public Ask Mergwell widget hardened against abuse and model disclosure (#405)

## [1.0.17] - 2026-06-03

### Added
- Rate-limit team invitations to prevent email spam abuse (#400)
- GitLab/CLI: show OAuth redirect URI and scopes, and review unsynced PRs on demand (#399)
- OpenAI Codex (gpt-5.3-codex) support via the Responses API (#397)
- Adaptive low-credit warning threshold based on burn rate (#396)
- Gate chat completion on the org spend limit (#385)
- Microsoft social login, with Graph-based email resolution and account linking (#383)
- Remove and restore repositories with sync-safe dismissal (#379)
- Seed GPT-5 Codex and GPT-5 Codex Mini models (#374)
- Docs: right-side table of contents, floating Ask AI, and restructured navigation

### Fixed
- Verify "missing X" findings against the full file to kill truncated-diff false positives (#392)
- Encrypt per-org AI provider keys at rest and decouple the data key (#395)
- Bitbucket: cache repo file tree by branch HEAD SHA to stop rate limits (#398)
- Bitbucket: resolve integration by webhook UUID to fix multi-tenant 401 errors (#382)
- Qdrant: skip upsert for points with empty embedding vectors (#384)
- Repo graph labels and focus state now readable in light mode (#386)
- Email: claim credit-low cooldown atomically to prevent duplicate sends (#381)
- GitHub: redirect to login when the install callback has no state (#380)

## [1.0.16] - 2026-05-11

### Added
- GitLab integration: OAuth, webhook, and merge request review support (#360)
- Encrypt all integration OAuth tokens at rest (#363)
- Chat now uses the org-selected model and surfaces defaults in settings (#364)
- Show the resolved AI model in repository AI Models dropdowns (#367)
- Async community review pipeline and configurable announcement bar (#358)
- Admin endpoint to retry stuck PR reviews (#356)
- Copy button on assistant chat messages
- Open-source landing page with nav, footer, and hero links
- Announce free reviews for open source projects (#345)
- GitHub Action documentation page (#357)
- Bug bounty policy, hall of fame, and security.txt

### Fixed
- GitLab clone failing with "could not read Username" because git smart-http rejects Bearer (#366)
- Ask Mergwell chat: cap response length and abort stream on connection close (#355)
- Skip credit check for community orgs to prevent cost errors (#343)
- GitHub Action now rejects an invalid API token instead of silently falling back to community (#344)
- Qdrant: retry transient network errors on upsert
- Qdrant: return empty results when the query vector is empty (#342)
- Escape semicolons in Mermaid sequence diagram messages
- Reset repository analysis status when a run is cancelled

## [1.0.15] - 2026-05-01

### Added
- Knowledge Center: pin documents to always include in every review, regardless of diff similarity (#317)
- Review output language: organization-level setting for the prose language of summaries, finding titles, and descriptions. Code, identifiers, and `suggestion` fields stay in the source language. (#318)
- Repository-level config files (`.octopus.md` / `AGENTS.md` / `CLAUDE.md`, customizable). Opt-in per repo. Each enabled repo runs the file through a sandboxed Haiku extraction pass that strips meta-instructions and emits a clean rule list, cached by content hash. Extracted rules are injected as untrusted data inside the user message, never the system prompt. (#319)
- Central review category list with per-category severity thresholds and a pill-style picker (#330)
- Landing page refresh: provider chips, new hero, and a feature switcher (#334)
- Explainer banner for pinned documents in the Knowledge Center (#336)
- Route reviews of 300+ file PRs to a dedicated internal-cli worker (#309)

### Fixed
- Snap findings whose line range partially misses the diff onto the nearest changed line within ±10 lines, with a small note. Previously high-severity findings could drop to the summary table even when the change was within reach. (#321)
- Show "✅ No new issues detected since the last review" on re-reviews with zero findings, instead of leaving the comment looking empty. (#321)
- Sanitize mermaid blocks in review body before posting to GitHub (#310)
- Gate internal-cli routing behind `ENABLE_INTERNAL_CLI` flag
- Match `.octopus-ignore` artifact directories by path segment instead of substring (#328)
- Tighten Ask Mergwell scope guards and stop message overflow (#332)
- Compute resolved-finding count from outdated prior comments rather than the live set (#338)

### Changed
- Tighten the LLM prompt to require finding line numbers reference added (`+`) lines in the diff, not context lines. (#321)

## [1.0.14] - 2026-04-29

### Added
- Jira integration: connect a workspace, map repositories to projects, and create issues from review findings (#265)
- Repository graph view with structural and semantic edges (#287)
- "The Story" section on landing page and X (Twitter) link in footer (#302)
- Boot-time reconciliation of stale repository states for improved reliability (#296)
- Cross-process review cancellation via Redis pub/sub (#294)

### Fixed
- Embeddings batching splits on 300k-token errors with a tighter estimate (#298)
- Deterministic UUID mapping in Qdrant for non-UUID point IDs (#300)
- Default branch now resolved from GitHub repo metadata instead of webhook payload (#290)
- Sidebar scroll overflow and safe-area inset on the bottom row (#308)

### Changed
- Usage page redesigned around user-facing activities (#306)
- Version-update toast redesigned with a changelog link

## [1.0.13] - 2026-04-24

### Added
- Comparison landing pages: /compare hub, /vs-coderabbit, /vs-greptile (#275)
- HMAC-signed GitHub App install flow with clearer error dialogs (#273)
- Rotating "Ask anything" entry point in the app sidebar (#279)
- Help & Docs menu in the app sidebar (#248)
- Organization avatar upload (Cloudflare R2) (#249)
- Email validation and Gmail alias normalization on sign-up (#264)
- Refreshed landing footer social links (#247)

### Fixed
- Embeddings batching now respects OpenAI's 300k-token per-request limit (#283)
- Prevent duplicate review runs across replicas (#266)
- Transaction history pagination shows the correct total (#263)
- Balanced Mermaid activate/deactivate across alt/else branches
- Rename Mermaid sequence participants that collide with reserved keywords (#250)
- Chat responds in the language of the user's latest message only (#254)

### Changed
- SEO pass across docs and blog: canonical URLs, richer meta descriptions, BlogPosting JSON-LD, explicit AI-bot rules in robots.txt (#277)

### Removed
- In-app admin panel (#260)

## [1.0.12] - 2026-04-16

### Added
- User display name management with auto-derive from email (#232)
- CLI quick start guide on API tokens page (#235)
- Redesigned landing page feature grid with hero card layout (#208)
- Coupon code system for credit redemption (#213)
- Organization creation limited to 3 per user (#214)

### Fixed
- Scope repository unique constraint to organizationId and rework Bitbucket workspace OAuth (#231)
- Pass orgId through GitHub OAuth state for reliable org association (#207)
- Org membership validation on Pubby auth and trigger endpoints (#220)
- Input validation on user and organization name fields (#219)
- Harden /api/auth/device against abuse (#203)
- Spend limit banner shows detailed status (#215)
- Event bus observer initialization race condition (#209)
- Issue creation dialog content overflow on long descriptions (#234)
- Blog slug uniqueness respects soft-deletes (#233)

### Security
- Remove deprecated collab integration and fix IDOR in generateIssueContent (#217)

## [1.0.11] - 2026-04-09

### Added
- Finding verification via Qdrant to reduce false positives
- Review Logs page (#195)
- Production-ready Terraform for AWS self-hosting (#193)
- Delegate chat answer generation to local agent (#186)

### Fixed
- Emit repo-analyzed event from all analysis trigger paths (#200)
- Improved re-review scoring and resolved findings tracking (#197)
- Sanitize semicolons in Mermaid and skip diagrams for docs PRs (#196)
- Reduce false positives in review engine prompt and validation (#188)
- Correct domain and page URLs in Ask Mergwell system prompt
- Fallback to /files endpoint when GitHub returns 406 on large diffs

## [1.0.10] - 2026-04-06

### Added
- Incremental indexing on PR merge (#181)
- Stale index warning in chat context (#183)
- Support @octopusreview mention variant in webhooks (#174)

### Fixed
- Atomic index claim to prevent duplicate indexing (#182)
- Prevent duplicate review processing with atomic claim (#175)
- Persist credit-low email cooldown in database (#167)
- Show raw numbers for landing page stats (#168)

## [1.0.9] - 2026-04-04

### Added
- Bug Bounty page (#136)
- Landing page stats with real-time updates (#158)
- Pagination to admin jobs page (#146)
- Stale index support in repositories UI with status filter dropdown (#143)
- Session-aware CTA button to docs header (#134)
- diffFields audit utility for field-level change tracking (#153)

### Fixed
- Duplicate review guard now includes pending status (#162)
- Sanitize Mermaid state diagram notes and descriptions (#148)
- ObfuscatedEmail polymorphic tag to avoid nested anchor elements (#145)
- Top loader stuck on hash navigation and fast query param changes (#144)
- Handle PR synchronize events and post neutral check runs for blocked authors (#142)

### Changed
- Reduce false positives and improve review validation (#152)
- Migrate confidence scoring from string to numeric 0-100 scale (#131)
- Use Cloudflare geolocation headers instead of async IP lookup (#130)
- Improve Ask Mergwell chat mobile UX (#159)

## [1.0.8] - 2026-04-02

### Added
- CLI quick install section with bash/PowerShell installer scripts (#115)
- Claude Code integration docs page and footer branding
- Review processing moved to pg-boss queue with admin-configurable settings (#123)
- Auto-detect OS to pre-select CLI install platform tab
- AI provider logos to hero section
- Server ID to version endpoint (#129)
- Nginx reverse proxy config for web/review-engine routing (#127)

### Fixed
- CLI installer scripts now download .tar.gz archives instead of raw binaries
- Install scripts with tmpdir fix, tty prompt, and no-sudo default
- Cohere logo height alignment with other provider logos (#128)
- Docs path references and Windows CLI install command

## [1.0.7] - 2026-04-01

### Added
- Landing page overhaul with bento grid features, FAQ accordion, and Review Engine animation (#108)
- Email template system with database-driven templates, Resend integration, and pg-boss job queue (#109)
- Admin UI for email template management with AI-powered generation and bulk sending (#109)
- Session management page with active session list, device tracking, and revoke actions (#110)
- Knowledge base templates for one-click content creation with 8 pre-built templates (#111)
- Marketing email opt-out toggle in notification settings (#109)
- Rotating hero text animation on landing page (#99)

### Fixed
- Middleware redirect poisoning via X-Forwarded-Host header replaced with explicit URL config (#113)

### Changed
- Org switcher redesigned with searchable dropdown and colored avatars (#112)
- User menu revamped with view-switching pattern and sign-out confirmation (#112)
- Sidebar chat button repositioned with improved styling (#112)
- Review helpers extracted into separate module with unit tests (#100)

## [1.0.6] - 2026-03-29

### Added
- Changelog docs page with timeline UI, colored section cards, and PR links (#93)
- CODEOWNERS for automated review assignment (#94)
- Mergwell Changelog skill for automated CHANGELOG.md updates (#95)

### Fixed
- Mobile navbar logo now navigates to home page (#96)
- React/react-dom version mismatch (19.2.3 → 19.2.4) (#96)

## [1.0.5] - 2026-03-29

### Added
- Status page system with public and admin interfaces, real-time updates via Pubby (#81)
- Audit logging system with admin UI and event observers (#82)
- Organization types (Standard/Community/Friendly) and community program management (#83)
- Review pipeline: cancel stuck reviews, local review API, GitHub Action endpoint, review simulator (#84)
- Chat repo context, multi-language translation, sidebar rename to "Ask Mergwell" (#85)
- Billing: credit-low alerts, GitHub Marketplace webhook, usage page credit banner (#86)
- Linear auth error handling with reconnect UX
- CLI auto-org creation for new users

### Fixed
- CI lint errors and TypeScript type inference issues (#88)
- Escape user-controlled strings in email HTML templates (#87)

### Changed
- README branding image updated (#74)

## [1.0.4] - 2026-03-27

### Added
- Chat button on repository detail page (#70)

### Fixed
- Dedup now covers summary table findings, not just inline comments
- Apply period/repo/author filters to Issues by Severity on dashboard

### Changed
- UI improvements across landing page, brand assets, and settings (#69)

## [1.0.3] - 2026-03-26

### Added
- Local agent infrastructure and Ask Mergwell public AI chat (#60)
- Email notification settings (#54)
- Blog system with admin CRUD, public pages, and search (#59)
- Brand guidelines page and Resources nav dropdown (#53)

### Fixed
- Review engine: critical findings visibility, empty diagrams, and false positive reduction (#67)
- Brand page typography section responsive on mobile

### Changed
- Review engine improvements, Bitbucket clone indexing, and UI enhancements (#58)
- CLI moved to separate repository

## [1.0.2] - 2026-03-24

### Fixed
- Sanitize escaped quotes in mermaid node labels (#51)

## [1.0.1] - 2026-03-24

### Added
- Package analyzer UI, API routes, and admin panel (#44)
- Package analyzer library for npm dependency security scanning (#43)
- Getting started, glossary, and skills documentation pages (#46)

### Changed
- Landing page UI updates and styling improvements (#47)

## [1.0.0] - 2026-03-24

### Added
- Onboarding tips on dashboard
- SEO metadata, OG tags, sitemap, robots.txt, and llms.txt
- Block specific PR authors from triggering reviews (#27)
- Dim unicorn 3D scene on text selection (#16)
- Social links and Product Hunt badge to landing footer (#15)
- Discord and LinkedIn links to landing footer (#31)
- Comprehensive unit test suite for core libraries (#37)

### Fixed
- Findings summary regex matches full table including separator rows
- Preserve review summary/score on re-review, only replace findings table
- Re-review filter updates main comment and findings count
- Per-finding feedback parsing, emoji recognition, and inline comment dedup (#33)
- Reset indexing status when abort controller is missing (#30)
- Suppress dismissed findings in Additional findings summary (#25)
- CI lint failures across all packages (#36)

[1.0.26]: https://github.com/octopusreview/octopus/compare/v1.0.25...v1.0.26
[1.0.25]: https://github.com/octopusreview/octopus/compare/v1.0.24...v1.0.25
[1.0.24]: https://github.com/octopusreview/octopus/compare/v1.0.23...v1.0.24
[1.0.23]: https://github.com/octopusreview/octopus/compare/v1.0.19...v1.0.23
[1.0.19]: https://github.com/octopusreview/octopus/compare/v1.0.18...v1.0.19
[1.0.18]: https://github.com/octopusreview/octopus/compare/v1.0.17...v1.0.18
[1.0.17]: https://github.com/octopusreview/octopus/compare/v1.0.16...v1.0.17
[1.0.16]: https://github.com/octopusreview/octopus/compare/v1.0.15...v1.0.16
[1.0.15]: https://github.com/octopusreview/octopus/compare/v1.0.14...v1.0.15
[1.0.14]: https://github.com/octopusreview/octopus/compare/v1.0.13...v1.0.14
[1.0.13]: https://github.com/octopusreview/octopus/compare/v1.0.12...v1.0.13
[1.0.12]: https://github.com/octopusreview/octopus/compare/v1.0.11...v1.0.12
[1.0.11]: https://github.com/octopusreview/octopus/compare/v1.0.10...v1.0.11
[1.0.10]: https://github.com/octopusreview/octopus/compare/v1.0.9...v1.0.10
[1.0.9]: https://github.com/octopusreview/octopus/compare/v1.0.8...v1.0.9
[1.0.8]: https://github.com/octopusreview/octopus/compare/v1.0.7...v1.0.8
[1.0.7]: https://github.com/octopusreview/octopus/compare/v1.0.6...v1.0.7
[1.0.6]: https://github.com/octopusreview/octopus/compare/v1.0.5...v1.0.6
[1.0.5]: https://github.com/octopusreview/octopus/compare/v1.0.4...v1.0.5
[1.0.4]: https://github.com/octopusreview/octopus/compare/v1.0.3...v1.0.4
[1.0.3]: https://github.com/octopusreview/octopus/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/octopusreview/octopus/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/octopusreview/octopus/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/octopusreview/octopus/releases/tag/v1.0.0
