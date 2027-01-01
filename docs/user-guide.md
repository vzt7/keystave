# Keystave User Guide

Detailed guide to capturing notes, configuring Auto-extract, matching options, exploring the canvas, and connecting external agents through MCP.

- [Capturing and extracting notes](#capturing-and-extracting-notes)
- [Auto-extract setup and scope](#auto-extract-setup-and-scope)
- [Semantic search and the E5 model](#semantic-search-and-the-e5-model)
- [Reviewing changes and exploring the canvas](#reviewing-changes-and-exploring-the-canvas)
- [Files, offline work, and long notes](#files-offline-work-and-long-notes)
- [Data sent to AI models](#data-sent-to-ai-models)
- [External agents and MCP](#external-agents-and-mcp)

## Capturing and extracting notes

**Quick notes.** Choose **Note** or press **Cmd/Ctrl+Shift+J** in the app. Press Enter to save a new Markdown file, or Shift+Enter to add a line. You can start the next note as soon as the original is saved. In **Chat**, choose **Save as note** to keep a message as a separate Markdown file. In the same window, the message then offers **Open saved note** or **Save a copy**.

**Where to save.** Click the folder below the Note input to pick a project folder, enter a new path or rename the current folder in place. Keystave creates `Inbox/` or your new path on first save. Switching folders leaves existing notes in place. Renaming an existing folder moves its contents and updates Keystave citations after confirmation.

## Auto-extract setup and scope

**Choose how to extract.** Click the sparkle icon above Settings in the lower left to open **Extraction**. Both modes turn source notes into points with citations on the canvas. They share one queue and one progress display.

Extraction keeps stated causes and effects separately traceable. Conditional outcomes stay conditional. If a step disappears while its evidence still matches, Keystave keeps that step and flags it for review. You can correct the cause of an event while keeping its consequences. Cite an explicit correction when adding it to the end of a note. Ordinary report labels, Markdown emphasis and unrelated comments can leave the cited facts unchanged. A heading can also identify a different incident or mark an entire account as withdrawn.

When you save a note, Keystave checks affected causal links locally, even if extraction is paused or fails. A changed passage or an explicit denial can suspend a link without removing its points. Formatting or moving a uniquely identifiable passage usually keeps it. An automatic review cannot reverse your choice to keep or withdraw a link. New contradictory evidence can still suspend a link you kept. The local check cannot recognize every paraphrase.

Chat and external MCP tools can add a manual point and refer to an extracted point. To change an extracted observation, edit the note. Use **Review** to decide a connection between extracted reports. Tools cannot falsify an extracted point, undo your decision or bypass it by copying the observations from a What-If branch. If you want to undo a decision yourself, use the history panel.

A new statement connecting two notes can appear in **Review** even if a previous search found no link. Compare it with both original observations. Extraction keeps the original wording of points involved in a cross-note review. A repeated report or correction for the same numbered incident cannot replace a pending decision or undo a withdrawal. A new step after that incident can still be extracted.

Older links without a trustworthy extraction record stay in the case and in **Review**, outside active reasoning. Decisions require current, trusted sources for both points. When two notes use the same words for different incidents, check the dates, sites and incident numbers in **Review**. Keystave leaves ambiguous connections for you to decide. Opening a project does not resend notes or repair old gaps.

After updating, close older copies of Keystave that have the project open. Older versions may show different links. Rebuilding the index checks older links against locally verified extraction records. You do not need to reopen **Review** or send notes to the model for this check.

Two notes about the same subject in a numbered incident can support the same step. A missing date can still flag a duplicate. Two different dates keep the events separate. If you remove a passage naming a site, the other note must still verify the original account. Replacing a site name cannot transfer the link. If the accounts conflict, check the citations in **Review**. If you pause extraction, look for a shared review row for matching notes in your last manual selection. Keeping a step acknowledges the conflicts you reviewed. A new correction can suspend the step again. Disagreement in another note alone cannot withdraw it. Repeating the same account of a numbered incident cannot override your withdrawal. Undo can reopen the decision.

**Chat drafts and references.** Type @ to reference a note. Shift+Enter adds a line. Use `/extract` with a file path or choose between the open and referenced notes. Check the scope before confirming. Cancel keeps your input. If a shortcut would replace a draft, use **New conversation** to keep both.

**During a turn.** If you scroll away, choose the pending approval shortcut to inspect the proposed change. After a connection failure, check the model settings or restore the question for editing. Check previous writes before sending again.

**Choose models.** In **Settings → Models**, use **Edit connection** to change the provider, URL or credentials. With more than three models, search by name or ID, combine terms such as `deepseek flash`, or filter by family and adjustable effort. Use the arrow keys and Enter to choose a default. Changing models in Settings or Chat keeps the list in the same order. Escape clears the search and filters. **View all** opens the full list.

**Add models.** Open **Add models** and click **Fetch** to check what your provider offers. Select models across pages or searches, then click **Add selected**. The first selection becomes the default if you have none. For an unlisted local model, use **Add manually**. Click **Save Settings** to apply your changes.

**Unsaved changes.** Adding models updates the list in Settings. If you close before saving, choose **Save and close**, **Keep editing** or **Discard changes**. For edits on another tab or in both the global and project settings, choose **Review changes** and save each scope separately.

**Model catalog.** **Update** refreshes public model names and reasoning options. The date shows when the current catalog was downloaded. Keystave uses the newer of its built-in and downloaded copies, even after an upgrade. It refreshes automatically when neither copy is usable or the newer copy is over a month old. You can keep working offline.

**Reasoning effort.** Click the model name in Chat to adjust **Chat** and **Extraction** separately. The sliders appear when Keystave recognizes the selected model ID and knows its effort levels. A custom alias may hide them. A faint bar without dots shows the default. **Model default** leaves Chat to the service. **Reasoning off** means you explicitly selected Off. A model without known controls can still reason. Drag either slider or use the arrow keys. The highest level turns amber. Manual and automatic extraction use the same setting, which you can also change in **Extraction**. A change takes effect on the next request. Keystave remembers each model’s choices on this device. Use the reset button beside either slider to restore its default.

- **Manual extraction** lets you select `.md`, `.markdown` and `.txt` notes for a one-time pass. Confirm the selection to send the saved notes to your model and write the results by topic. With **Confirm Writes**, review each note’s proposal before allowing or skipping it. You can also copy instructions for an external MCP agent. The selection leaves your automatic permissions unchanged.
- **Auto-extract** tracks only `.md` notes in the folders you authorize, including new and edited files. The picker counts `.markdown` and `.txt` files separately because they require manual extraction. File extensions are case-insensitive. The agent groups points by topic and checks connections across notes. You can inspect changes and undo them in **History**.

**Which note runs next?** The current request finishes first. Ready manual notes go next, followed by the remaining automatic work. Selecting a note already in progress reuses that request. Keystave skips a note when the queue has already processed the same content. An edited note outside the automatic scope needs a new selection. You can use manual extraction with Auto-extract off.

**Set up Auto-extract once per project.** Connect a model that supports OpenAI-compatible tool calls. Choose **Ask before high-risk operations** or **Fully autonomous** in Settings. Open **Extraction → Auto-extract**. **Choose folders** starts with your quick note folder selected. Search by name or path, include folders and exclude any subfolders you want to leave out. **Entire project** also covers notes at the project root. Click **Next**, review the scope and model, then confirm. Changing where you save notes leaves this permission unchanged.

**How it finds connections by default.** While the project is open on the main branch, the agent extracts points and cites the original lines. Keystave compares keywords, aliases and existing references, then uses E5 when installed and selected to find points with similar meanings in the selected notes. This matching runs on your device with all plugins off. The agent reviews possible connections in batches before linking them. It can connect “payment requests must be idempotent” with “I tapped Pay twice and saw only one charge.” Extraction and review still use your configured model.

**Keep extracting in the tray.** With permission for unattended writes, closing to the system tray keeps the current queue running. Only authorized folders are monitored for new notes. Model calls can still incur charges. Use the tray menu to return to the same window. Pausing Auto-extract stops automatic work. Confirmed one-time jobs can still run. Quitting, switching to lightweight MCP mode or closing with close-to-tray disabled stops processing until you reopen the project.

**Check progress.** Open **Extraction** to see the current step, count, manual work remaining and elapsed time. During extraction the count advances when a whole note finishes. Hover over the filename for its path or the latest topics for the previous note and its results. Empty and unreadable notes count as skipped. Open **Review** to check problems.

**Results saved, progress sync pending** means the project already has the result. Keystave retries the local settings update automatically. You can close and reopen the project without sending the same note again.

**Explore connections.** Browse all connections by topic, open either source, select both points on the canvas or start a Chat draft with both points attached. Choose **Extraction settings** to change the scope or pause. Open **History** to inspect and undo changes. Keystave remembers reviewed pairs, including rejected ones, across restarts. When a point changes, it can be checked again. The search is selective and the agent can miss a connection or make a mistake.

## Semantic search and the E5 model

**Choose how to search.** In step 3 of the first-run guide, choose **Download and turn on** to find related points by meaning in Chat and MCP. An English question can find a point written in Chinese. You can finish setup while the download runs. If the files are already installed, choose **Turn on semantic search**.

Choose **Not now** to skip the download. You can still take notes, chat and search by keyword, though you may miss points that use different words. Select **Search** on the summary to change your choice or retry.

**Customize in Plugins** opens **Semantic Recall** right from step 3. You can import an offline package or select your own service. To use that service, enable the plugin. Close Settings to return to the same step. You can also open **Settings → Plugins → Semantic Recall** later.

**Install E5.** All desktop installers are On-demand. Downloading the multilingual E5 Small package from GitHub uses about 53 MiB. For offline installation, download the [E5 v1 ZIP](https://github.com/vzt7/keystave/releases/download/e5-small-w4a8-win-v1/keystave-e5-small-w4a8-win-v1.zip) and copy it to the offline computer. Select the unopened ZIP in **Settings → Plugins → Semantic Recall** or **Auto-extract**. The same package works on all supported platforms. App updates reuse the installed model. If a version before 0.1.6 cannot download E5, update Keystave or import this ZIP. Keystave verifies it and stores about 72 MiB once per user. Local matching needs no embedding API key.

**Private releases.** Automatic updates and in-app E5 downloads require public access. For private releases, use a GitHub account with repository access to open [Releases](https://github.com/vzt7/keystave/releases), download the installer and E5 ZIP, then update manually and import the ZIP. The app cannot fetch private files through your browser session.

**Using only the CLI.** Run `keystave model status` to check the shared local installation. Use `keystave model download` or `keystave model import <zip>` to install E5. Use `keystave model revoke` to stop automatic downloads. These commands leave the plugin switch unchanged.

**Download permission.** Choosing download allows Keystave to fetch this version again if files go missing or need repair. The download sends no notes or provider keys. You can revoke this permission in plugin settings without deleting the model. Offline import grants no download permission. Installing from settings or Auto-extract leaves the plugin switch unchanged.

**Upgrading.** Saved service settings, project choices and compatible E5 files carry over. If an old version recorded only the enabled switch, Keystave defaults to local E5. To keep using the old Ollama default, select **Ollama** in plugin settings and enable the plugin again. Older installers that included a model now update to On-demand. If you rely on offline matching, save the ZIP before updating. When E5 is missing, install it from plugin settings or Auto-extract. Older MiniLM vectors cannot be used with E5. Keystave rebuilds the relevant indexes as needed.

**While E5 is unavailable.** Search still uses keywords. Auto-extract can extract points and review keyword matches whenever your configured agent is reachable. With local matching selected, it checks new candidates as the model and index become ready, reusing decisions on unchanged points. You can use Auto-extract with Semantic Recall switched off. The two share E5 files and keep separate indexes.

**Using your own embedding model.** Select Ollama or an OpenAI-compatible service in **Semantic Recall**. Leave the minimum score blank for the recommended threshold. Existing service configurations are preserved. To use that index for Auto-extract, select **Semantic Recall plugin** in **Extraction settings**. New setups suggest this when the plugin is enabled with an external service. Existing projects keep their saved choice. **Keywords only** skips embeddings for Auto-extract.

**Optional source indexing.** By default the plugin searches structured points. To include original notes and line references, enable **Index sources notes locally** for this project. The separate **Index sources notes** permission applies when using an embedding service. Local approval never authorizes sending notes to a service. Leave **Auto Incremental Index** on to keep the plugin index current.

## Reviewing changes and exploring the canvas

When a note changes in a way that conflicts with an earlier decision, Auto-extract can flag it for **Review** while keeping the original decision. Results depend on the model and the context it sees.

- **Check a causal link.** In **Review**, browse findings in pages of 20. Open a row to compare the cause, effect, citations and any correction. Disputed passages appear first. Click a source to jump to the cited line. Wait for any running job to finish. If the supporting statement disappears, the two observations alone cannot restore the link. When required evidence is missing, too long to display or refers to different subjects or events, **Keep causal link** is unavailable. Check the notes, correct them if needed and run manual extraction again. Keeping a disputed link requires a second confirmation. **Withdraw causal link** records your decision. **Decide later** leaves it pending. These choices make no model calls.
- **Check new evidence.** Suppose one note reports a pressure drop and another reports a shutdown. If you add “The pressure drop caused the shutdown,” extraction can flag the link even when both points look unchanged. Accepting replaces an existing general link. Declining keeps it. Undo in **History** restores the earlier relationship and reopens the suggestion if the notes still support it.
- **Connect two notes.** When two notes share an event, compare both accounts in **Review**. **Connect notes** adds one causal link. **Keep separate** leaves both local chains intact and covers the same connection proposed from the other side. You can still decide if the agent makes no connection, Auto-extract is paused or extraction fails, provided both steps are verifiable. Reopen the review after an edit to see the current passages. Resolve any dispute before connecting the notes.
- **Review other changes.** For a cited node on the canvas, choose **View canvas** or **Discuss in Chat**. Discussion prepares a draft for you to send. **Mark reviewed** dismisses that finding for this revision and leaves the graph unchanged.
- **Explore on your own.** Select a decision on the canvas. Under **Causal links**, a left arrow points from the listed node to your selection. A right arrow points from your selection to the listed node. Hover over a row to read the full connection. Click it to follow the link and open a citation to check the original passage.
- **Fit the graph.** Click the zoom percentage to see the whole project or the current document. This keeps your viewing angle in 2.5D and 3D. Use the wheel or pinch over the area you want to inspect. Large graphs can zoom out past 1%. On the canvas, Cmd/Ctrl+0 fits the graph when app zoom is at 100%. Otherwise it resets app zoom first.
- **Explore a large graph in 3D.** Wide, shallow graphs automatically gain more vertical space between documents and between layers within a document. Drag the background to orbit and see how the layers line up. Zooming leaves their positions fixed. Small graphs, 2D and 2.5D keep their usual spacing.
- **Ask for a guided view.** Open **Follow** next to **Canvas docs** and turn on **Follow agent**. In Chat or when the canvas is very narrow, look in the top right. Select a node and ask the built-in agent, “Show me why we chose 7:30. Focus on the reason, then open the cited note.” Move the canvas yourself or click **Pause following** to take over. In **References only** mode, you choose which links to open. **Return to start** restores the selection, time and branch from before the first jump.

**Multi-select and Chat drafts.** To ask about two notes together, select one node and Shift-click the other. For a larger group, click **Box select** beside the zoom level and drag around the nodes. Hold Shift to add more. Choose **Discuss in Chat** to add the selection to your draft. Check the references above your message before sending. **Deselect all** closes the inspector and keeps the references you pinned.

**Timeline and What-If branches.** The timeline shows which nodes were visible on a given day and their status. Text and links reflect the current files. Hover over a date for details. When viewing history, choose **Back to latest** beside the date in the bottom bar. To try an alternative (such as moving a meeting to Saturday) without changing the original plan, create a **What-If** branch.

## Files, offline work, and long notes

**Editing paused after a configuration error.** If Keystave cannot read `.keystave/config.toml` while the project is open, your draft stays in the editor. Repair the file or restore a valid copy. Editing resumes automatically when the project is compatible. New chat messages stay in memory until you send another message in the same conversation after recovery. Quitting before then loses the unsaved messages.

**Opening an older app.** If another copy of Keystave upgrades your project, the open window switches to read-only. Keep a copy of any unsaved drafts. Update Keystave and reopen the project before editing it. Settings for an incompatible plugin file stay temporary. If an active directory has moved, open its new location before using Undo. In the CLI, `keystave undo --vault /path/to/project` targets that directory explicitly.

**Moving a project.** Select its new folder and choose **Relocate and Open** to keep the same project ID. You can also select the unavailable project in the picker and choose **Relocate Folder…**. This works even if another project now occupies the old location. If the selected folder changes before you confirm, select it again. A failed check leaves the original registration in place.

**Reopening a legacy project.** If an older project lacks an ID, select its original folder again in the project picker. Keystave restores its registered ID after reading the project. If a Markdown file cannot be read, repair it and retry with the same selection. If the folder belongs to a different project, check its location before proceeding.

**Duplicate node ID.** Back up the project before editing. Search the Markdown in `.keystave/cases/` and `.keystave/principles/` for the reported ID. Older case templates may repeat `#f-001`. Keep the ID on the node that existing links refer to. Give each other declaration an unused ID and update only the references intended for that node. Reopen the project after checking the links. Keep the backup because Undo stops if an earlier change would overwrite a manual edit.

**Unsaved conversations.** If a conversation fails to save, cancel and restore access to the project to try again. Choosing **Discard changes** removes the unsaved messages from the conversation immediately. The next message uses the saved history. A new What-If conversation inherits only saved messages from the main conversation. Messages you added on the branch stay there.

Keystave leaves your files in place. The local `.keystave/` folder holds structured Markdown, alternative scenarios and a search index you can rebuild. You can still use your editor, Git and backups.

Extraction saves each topic as a separate Markdown file under `.keystave/cases/`. One note can contribute to several topics and multiple notes can share a topic. Original notes and manually created cases stay intact. Existing points keep their IDs and files, including older points in `.keystave/cases/organized-notes.md`. An upgrade alone does not resend those notes. Missing sources, manually edited nodes and uncertain matches may need review. A point can remain visible while a disputed causal link is inactive.

After an upgrade, repeated reports of the same verified incident can appear as one review with several citations. A denial in any copy pauses the link. If copies disagree before your first decision, check and correct the notes or withdraw the suggestion. A previously kept link also pauses if its direction is unsupported or another copy was withdrawn. If an older version lost the record of the observation you reviewed, extracting the note again cannot prove what you saw then. Keystave keeps the decision and suspends the link. Check the original notes before withdrawing it or restoring a backup.

- **Offline or away.** You can pause extraction and keep writing. Temporary connection failures retry automatically. If all pending requests are waiting, the dialog shows when the next retry is due. Keystave checks for changes when you reopen the project. A different provider, endpoint or model needs renewed approval. Projects previously authorized for extraction alone also need approval for the extra link checks.
- **Long notes.** Auto-extract has no file-size cutoff. The model needs room for the note, instructions, related context and reply. If the provider rejects the request or reaches its output limit, open **Auto-extract** to see the reason. Your note and existing links stay intact. Adjust the model or service settings and choose **Retry failed items**, or edit the note to queue a new revision.

## Data sent to AI models

**What you authorize for Auto-extract.** The agent receives one complete UTF-8 Markdown note at a time along with existing topic titles and related point summaries from across your project. This covers existing files in the selected folders, new notes and edits made in any editor. Even a one-line edit sends that note again to check claims and update line citations. Comparing newly discovered pairs of points takes additional model calls and may incur charges. A manual run sends only the selected note versions with topic titles and related summaries. It grants no folder access or additional cross-note reviews. The import guide can scan in Chat first. Check the exact selection in **Manual extraction** before joining the queue.

**Checking corrections.** The agent can report corrections while extracting a note. Later connection checks send point summaries, topics and citations. Original passages, correction summaries and your decisions stay on your device during these checks. Deciding a link in **Review** makes no model call.

**Chat.** In Chat, the selected model can receive your message, project context and tool results. When the agent reads a document, the result includes its full text. A single turn can include several documents. You can use a local model. External clients handle information according to their own settings.

**Optional source indexing.** Built-in E5 computes embeddings on your device. A configured embedding service receives queries and structured point text. Enabling **Index sources notes** also lets the service receive chunks of eligible notes across the **whole project**, including folders outside Auto-extract. Switching back to a service restores its own saved permission.

## External agents and MCP

- **Built-in agent.** Connect a model that supports tool calls through Ollama, LM Studio, or an OpenAI-compatible API. The agent can navigate the workbench and, with write permission, edit free-form notes and update structured nodes.
- **External agents.** Use Cursor, Codex CLI, OpenCode, DSH, or Pi through MCP to read notes and update structured nodes and links. By default, writes require a client that supports confirmation. The Keystave MCP server does not expose free-form editing or canvas navigation. An external agent can edit Markdown through its own authorized file access.

**Choosing an MCP project.** A pinned project stays available when a different desktop project goes offline. If the pinned folder goes offline, restore it or select another project. After removing the last registered project, select a project again before asking a connected client to write.

If a project request reports an unreadable `tray-config.json`, Keystave pauses MCP project requests to avoid choosing the wrong folder. If another version wrote the file, use a compatible version to check the project selection. Once the settings are readable again, retry the request in the same session.

**Share a selection with an external agent.** In Canvas or Board, select nodes such as the meeting time and the last bus. Choose **Copy for MCP**, review the project ID, node IDs, file paths, date and branches, then copy and paste into the external chat. Ask “Use these recall arguments to check the plan as of this date. Which notes support it?” Your selection and draft stay private until you share them. The MCP project scope in Settings controls which project files the client can read, including files outside your selection.

**Follow MCP** shows new external edits in your current canvas view. Find the switch under **Follow** beside **Canvas docs** or in the top right in Chat. If you haven't set up the built-in agent, click **Follow MCP** directly. Move the canvas to take over or click **Pause MCP follow**. Keystave remembers your choice. You can still review edits in **History** and write permissions stay the same. **Return to start** restores your previous view and pauses following.
