# Privacy Policy — Acumatica Power Tools

**Short version: nothing is collected or sent to the developer or any third party. Everything runs locally in your browser.**

Firefox declares `data_collection_permissions: none`: no data is sent to the developer or any third party. The only requests the extension makes go to the user's own Acumatica origin: through the Experimental resolver, and through Upgrade Test, both described below.

Local processing only: no backend, telemetry, credentials or external data transmission. Site access is optional and scoped to an origin and can be revoked. Inspection results stay in panel memory and clear on navigation or panel close. When you switch tabs, the previous tab's inspection is kept in panel memory and restored when you return, unless that tab navigates or closes first. Field values are opt-in; password and hidden controls are never captured. Data reaches the clipboard only when you select Copy or Copy for AI.

Environment profiles (names, base URLs, tenant labels, classifications, colors and pinned positions) stay in local extension storage. Capture this environment reads only the current page's address into the add form; nothing is stored until you save. Environment makes no network requests.

Local storage also contains the user's AI prompt, the **Redact sensitive data before Copy for AI** preference (on by default), the Experimental resolver preference, the System/Light/Dark appearance choice, any Customizations colours the user picks (three colour codes) and the Links layout: the order of the links, which ones are hidden, and the label and Screen ID of each link the user adds. Added links hold no host, tenant or record data; they are built from the current page's site root when opened. Updating from a version before 1.0.16 deletes the retired Screens tab's recent Screen IDs and new-tab preference. Nothing uses storage.sync. Prompt text is filled locally; Copy for AI never contacts an AI service, and when Redact for AI is on, masks URLs/hostnames, emails, GUIDs, IP addresses, quoted string literals and opt-in field values locally before writing to the clipboard. Options displays no captured business data. Links navigate only when the user selects an entry; generated screen URLs drop record parameters and fragments.

## Permissions

| Permission | Purpose |
|---|---|
| activeTab | Read and inspect the page explicitly invoked from the toolbar. |
| scripting | Inject bundled MAIN metadata bridge and ISOLATED orchestration; register the badge only on saved profiles' granted origins. |
| storage | Store user profiles and prompts/preferences locally. Upgrade Test results use session storage, which the browser keeps in memory and clears when it closes. |
| sidePanel (Chrome/Edge only) | Display the toolkit's side panel. Firefox uses sidebar_action instead. |
| clipboardWrite | Write user-requested technical context, prompt text, screen links, profile export or a package inventory to the local clipboard; the clipboard is never read. |
| webRequest (optional) | Not granted at install. Requested, together with the one site's origin, when you start an Upgrade Test run. During a run it observes only the test tab the extension opened, on that origin, to tell when a screen has finished loading and whether a request failed. Request and response bodies are never read. The listeners are removed when the run ends. |
| Optional http://*/* and https://*/* origins | Acumatica can be self-hosted on arbitrary origins. Access is requested only for the selected origin and is revocable; broad optional patterns do not automatically grant access. |

Deleting a profile removes its badge registration if it was the last profile. Browser-granted origin permission can be revoked separately in extension settings. Profile exports may contain the URLs and tenant labels the user entered; export happens only on request.

Classic pages sometimes omit exact field and DAC names from browser memory. The optional **Resolve missing Classic metadata (experimental)** button invokes the same Acumatica callback used by its native Inspect Element feature, then makes a same-origin request to the read-only `Customization/WikiTooltip.aspx` field metadata service to qualify the returned DAC. Acumatica processes the native callback using the current page state, as it does when you choose Inspect Element yourself. The extension does not add the selected field value, URL query parameters, or fragments to the field-help request. Returned metadata is processed in memory and is not saved. Neither request is made unless you press that button. Both requests cannot occur while the Experimental setting is off (the default).

## Upgrade Test

Upgrade Test opens the screens of the current Acumatica site one after another and reports the ones that fail. It runs only when you press **Start** and only on the workspaces you tick. It opens one background tab of its own and navigates that tab; it never clicks, types, saves or runs an action on a screen.

- **Site map.** The list of screens is read from the site map the Acumatica page already holds in memory. Only Screen IDs, titles and workspace names are taken, plus a mark per entry saying whether its address opens the Generic Inquiry page or the report form. That mark is worked out inside the page, so the addresses themselves are not read into the extension. If the page has no site map, **Load site map** makes one same-origin request to `frameset/sitemap`, which is the request the Acumatica menu itself makes. The site map is kept in panel memory and is never stored.
- **Trace.** After each screen loads, the extension makes one same-origin request to `apiweb/telemetry`, the document behind Acumatica's own Trace page, from inside the test tab. It keeps the exception type, message and a trimmed stack trace of entries that carry an exception or an error, and discards everything else in the response, including the SQL samples. Exception messages come from your Acumatica server and may mention business values.
- **Report versions.** When a tested screen is a report form, the extension reads the list of saved versions the form already holds in memory: each version's number, whether it is active, its created date and its description. It makes no request for this, and it never activates, deactivates, downloads or edits a version. The report's file name and contents are not read.
- **Network.** With the optional webRequest permission, the extension watches the test tab's requests to your site: their addresses, status codes and timing. Nothing else is observed and no other tab is watched.
- **Results.** Each screen's result (Screen ID, title, workspaces, status, message, details and, for a report, its version summary) is held in panel memory and mirrored to `chrome.storage.session`, which the browser keeps in memory and clears when it closes. This lets a run be resumed after the panel is closed. **Clear results** removes it. **Compare CSV** reads a previously exported Upgrade Test CSV locally into panel memory to highlight regressions and fixes; the baseline file is never stored or transmitted. Nothing from Upgrade Test is written to local storage.
- **Leaving the browser.** Results leave the panel only when you press **Export CSV**, which saves a file on your computer, or **Copy failures** or **Copy for AI**, which write to the clipboard. Copy failures holds each failed screen's ID, title, workspaces, message and details, including the stack trace. Copy for AI holds the same text under a built-in prompt, with the name you gave the saved environment and a count of results. Neither includes the site's address, and no AI service is contacted: what you paste, and where, is your choice. Exception messages may mention business values, so read the text before sharing it.

A run adds load to the site, because every selected screen is opened once. On an environment saved as PROD, Start asks for confirmation first.

## Customizations

Customizations lists what one or more customization packages contain, and compares multiple packages for overlapping items and combined Classic and Modern UI coverage. It reads the files you choose or drop on the tab, and it makes no network request of any kind: not to your Acumatica site, not to the developer, not to anyone else.

- **What is read.** From each package ZIP, the extension reads the ZIP's own index and the single entry named `project.xml`. No other entry is unpacked or inspected, so compiled code and other files in the package are never opened; they are known only by the names `project.xml` lists. If a ZIP has an archive comment, finding its index means reading up to the last 64 KB of the file, which is searched for the index marker and nothing else. A `project.xml` chosen on its own is read whole.
- **What is kept.** Only names: screen IDs, page and file paths, class, table, column and field names, report, generic inquiry, dashboard, access rights and article names, site map titles, and for a screen's workflow the new and modified actions, fields and workflows: their names and captions, an action's type, the screen or report it opens and where it opens, and inside a modified workflow the names of the states, actions, fields and transitions that changed. Source code, page markup, SQL, the rest of a workflow definition (conditions, parameters and field values, and every unchanged standard action and workflow), generic inquiry queries, dashboard widgets, role access flags, mobile scripts and report layouts are part of `project.xml`, but they are not copied into the list, shown, logged or stored.
- **Where it stays.** The list is held in panel memory until you choose another file, press **Clear** or close the panel. Nothing from a package is written to extension storage. Pressing **Test N screens** copies only the touched Screen IDs into the Upgrade Test tab's local Screen ID box inside the same panel; Upgrade Test runs only when you press **Start**.
- **Leaving the browser.** The list leaves the panel only when you press **Copy inventory**, which writes the same names (and, for multiple packages, their overlap summary) to the clipboard as text, or **UAT document**, which saves a Word file on your computer. That file is built inside the extension from the same names plus fixed test wording; it holds no source code and nothing is sent anywhere to make it. Names in a package can identify a customer or a product, so read the text before sharing it.

## Contact

Questions or concerns: support@acugenconsulting.com, or open an issue at
https://github.com/alconroy/acumatica-power-tools/issues
