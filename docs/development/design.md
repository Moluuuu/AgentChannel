# Agent Channel Web

## Visual theme

Use a restrained light workspace with a cool sidebar, an ink text hierarchy, thin separators and a warm accent for selection. Keep the existing CSS tokens in src/web/public/app.css authoritative. Reserve red for failures. Show a text equivalent for every color signal.

## Layout

Use a system sans-serif with tabular numbers for progress. Keep overview rows compact and the message column centered. Show one active view per project. Place long prompts, identifiers and history behind the selected task or message. On narrow screens move participant navigation above the content, stack columns and preserve keyboard access.

## Overview data

The first row pairs progress with decisions. Count every non-cancelled task, including child tasks, once. Only accepted tasks contribute to the acceptance rate. A Worker progress report belongs to its own task. An ACK confirms delivery and contributes nothing to acceptance.

When no tasks are tracked, show the outcomes of up to 30 recent replies available in the project snapshot. Group untracked blocked or failed reports by sender for review. A later unrelated success cannot prove that an old blocker was resolved. Group failed deliveries by recipient separately from current issues.

Keep the Leader visible. Collapse offline Workers only when they have no open work, outstanding delivery or host warning. Distinguish observed activity from task progress and label a past reply with its date. Keep archived members available from the directory. Clear disclosure and filter state on project switch.

## Reading messages

Show a short excerpt of long messages and a control to expand in place. Preserve the reader's position during refresh. Distinguish delivery details from the reading surface, and provide the original text for inspection and copying. Render common headings, lists, emphasis, inline and fenced code, quotes and simple tables as DOM text. Never execute markup or fetch resources supplied in a message.
