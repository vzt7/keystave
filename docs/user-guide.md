# Keystave User Guide

Detailed guide to capturing notes, configuring Auto-organize, matching options, exploring the canvas, and connecting external agents through MCP.

- [Capturing and organizing notes](#capturing-and-organizing-notes)
- [Auto-organize setup and scope](#auto-organize-setup-and-scope)
- [Semantic matching and model editions](#semantic-matching-and-model-editions)
- [Reviewing changes and exploring the canvas](#reviewing-changes-and-exploring-the-canvas)
- [Files, offline work, and long notes](#files-offline-work-and-long-notes)
- [Data sent to AI models](#data-sent-to-ai-models)
- [External agents and MCP](#external-agents-and-mcp)

## Capturing and organizing notes

**Quick notes.** Choose **Note** or press **Cmd/Ctrl+Shift+J** in the app. Press Enter to save a new Markdown file, or Shift+Enter to add a line. You can start the next note as soon as the original is saved. In **Chat**, choose **Save as note** to keep any message as a separate Markdown file.

**Where to save.** Click the folder below the Note input to pick a project folder, enter a new path or rename the current folder in place. Keystave creates `Inbox/` or your new path on first save. Switching folders leaves existing notes in place. Renaming an existing folder moves its contents and updates Keystave citations after confirmation.

## Auto-organize setup and scope

**Set up once per project.** Connect a model that supports OpenAI-compatible tool calls. Choose **Ask before high-risk operations** or **Fully autonomous** in Settings. Click **Auto-organize off** in the top right. **Choose folders** starts with your quick note folder selected. Search by name or path, include folders and exclude any subfolders you want to leave out. **Entire project** also covers notes at the project root. Click **Next**, review the scope and model, then confirm. Changing where you save notes leaves this permission unchanged.

**How it finds connections by default.** While the project is open on the main branch, the agent extracts points and cites the original lines. Keystave compares keywords, aliases and existing references, then uses a small built-in multilingual model to find points with similar meanings in the selected notes. This matching runs on your device with all plugins off. The agent reviews possible connections in batches before linking them. It can connect “payment requests must be idempotent” with “I tapped Pay twice and saw only one charge.” Extraction and review still use your configured model.

**What you can check.** Click the status in the top right to see progress, recent connections and items to review. Browse all connections by topic, open either source, select both points on the canvas or start a Chat draft with both points attached. Choose **Organization settings** to change the scope or pause. Open **History** to inspect and undo changes. Keystave remembers reviewed pairs, including rejected ones, across restarts. When a point changes, it can be checked again. The search is selective and the agent can miss a connection or make a mistake.

## Semantic matching and model editions

**Search by meaning in Chat and MCP.** Turn on **Semantic Recall** in **Settings → Plugins** to add semantic search to keyword results. New configurations use multilingual E5 on your device. No embedding API key is needed. Both Chat and external MCP clients use this setting. A question in English can find a point written in Chinese. Leave the minimum score blank for the recommended threshold. Auto-organize works with the plugin off.

**Built-in semantic matching.** Auto-organize and Semantic Recall share the same E5 model files. Each builds its own index for its task. **Model included** works without a separate model download. **On demand** downloads about 129 MiB from [Hugging Face](https://huggingface.co/Xenova/multilingual-e5-small/tree/761b726dd34fb83930e26aab4e9ac3899aa1fa78) on first use and shares a 72 MiB cache across projects. The download sends no notes or provider credentials. In-app updates keep your edition.

**While the model downloads.** Keystave can extract points and check keyword matches as long as your configured agent model is reachable. Failed downloads retry automatically. When the model and index are ready, Keystave checks newly discovered candidates and reuses decisions about unchanged points. Organizing a large library can still take many model calls.

**Using your own embedding model.** Select Ollama or an OpenAI-compatible service in **Semantic Recall**. Existing service configurations are preserved. To use that index for Auto-organize, select **Semantic Recall plugin** in **Organization settings**. New setups suggest this when the plugin is enabled with an external service. Existing projects keep their saved choice. **Keywords only** skips embeddings for Auto-organize.

**Optional source indexing.** By default the plugin searches structured points. To include original notes and line references, enable **Index sources notes locally** for this project. The separate **Index sources notes** permission applies when using an embedding service. Local approval never authorizes sending notes to a service. Leave **Auto Incremental Index** on to keep the plugin index current.

## Reviewing changes and exploring the canvas

When a note changes in a way that conflicts with an earlier decision, Auto-organize can flag it for **Review** while keeping the original decision. Results depend on the model and the context it sees.

- **Review a change.** Open the source to check the wording. For a cited node on the canvas, choose **View canvas** or **Discuss in Chat**. Discussion prepares a draft for you to send. **Mark reviewed** dismisses that finding for this revision and leaves the graph unchanged.
- **Explore on your own.** Select a decision on the canvas. Follow a connection to the reason and open its citation to check the original passage.
- **Ask for a guided view.** Select a node (such as a meeting time) and check that **Follow agent** is on. Ask the built-in agent, “Show me why we chose 7:30. Focus on the reason, then open the cited note.” Move the canvas yourself or click **Pause following** to take over. In **References only** mode, you choose which links to open. **Return to start** restores the selection, time and branch from before the first jump.

**Multi-select and Chat drafts.** To ask about two notes together, select one node and Shift-click the other. For a larger group, click **Box select** beside the zoom level and drag around the nodes. Hold Shift to add more. Choose **Discuss in Chat** to add the selection to your draft. Check the references above your message before sending. **Clear** removes the canvas selection and keeps the references you pinned.

**Timeline and What-If branches.** The timeline shows which nodes were visible on a given day and their status. Text and links reflect the current files. To try an alternative (such as moving a meeting to Saturday) without changing the original plan, create a **What-If** branch.

## Files, offline work, and long notes

Keystave leaves your files in place. The local `.keystave/` folder holds structured Markdown, alternative scenarios and a search index you can rebuild. You can still use your editor, Git and backups.

Auto-organize writes to `.keystave/cases/organized-notes.md` and leaves the source files intact. Missing sources, manually edited nodes and uncertain matches may need review. Old claims can remain visible until you resolve them.

- **Offline or away.** You can pause organizing and keep writing. Temporary connection failures retry automatically. Keystave checks for changes when you reopen the project. A different provider, endpoint or model needs renewed approval. Projects previously authorized for extraction alone also need approval for the extra link checks.
- **Long notes.** Auto-organize has no file-size cutoff. The model needs room for the note, instructions, related context and reply. If the provider rejects the request or reaches its output limit, open **Auto-organize** to see the reason. Your note and existing links stay intact. Adjust the model or service settings and choose **Retry failed items**, or edit the note to queue a new revision.

## Data sent to AI models

**What you authorize for Auto-organize.** The agent receives one complete UTF-8 Markdown note at a time and related point summaries from across your project. This covers existing files in the selected folders, new notes and edits made in any editor. Even a one-line edit sends that note again to check claims and update line citations. Comparing newly discovered pairs of points takes additional model calls and may incur charges. For a one-time import with a plan you approve first, use the read-only scan in the import guide.

**Chat.** In Chat, the selected model can receive your message, project context and tool results. When the agent reads a document, the result includes its full text. A single turn can include several documents. You can use a local model. External clients handle information according to their own settings.

**Optional source indexing.** Built-in E5 computes embeddings on your device. A configured embedding service receives queries and structured point text. Enabling **Index sources notes** also lets the service receive chunks of eligible notes across the **whole project**, including folders outside Auto-organize. Switching back to a service restores its own saved permission.

## External agents and MCP

- **Built-in agent.** Connect a model that supports tool calls through Ollama, LM Studio, or an OpenAI-compatible API. The agent can navigate the workbench and, with write permission, edit free-form notes and update structured nodes.
- **External agents.** Use Cursor, Codex CLI, OpenCode, DSH, or Pi through MCP to read notes and update structured nodes and links. By default, writes require a client that supports confirmation. The Keystave MCP server does not expose free-form editing or canvas navigation. An external agent can edit Markdown through its own authorized file access.

**Share a selection with an external agent.** In Canvas or Board, select nodes such as the meeting time and the last bus. Choose **Copy for MCP**, review the project ID, node IDs, file paths, date and branches, then copy and paste into the external chat. Ask “Use these recall arguments to check the plan as of this date. Which notes support it?” Your selection and draft stay private until you share them. The MCP project scope in Settings controls which project files the client can read, including files outside your selection.

**Follow MCP.** **Follow MCP** shows new external writes in your current canvas view. When an edit comes in, move the canvas to take over or use the separate MCP switch in the top bar. Keystave remembers your choice. Pausing lets you review edits from **History** without changing write permissions. **Return to start** restores your previous view and pauses following.
