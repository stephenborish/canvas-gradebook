# Mark up: a better way to grade students' files in SpeedGrader

**Status:** proposal only. Nothing in this folder is part of the extension. `docs/` is
left out of the packaged extension (`scripts/package-extension.js` packs only
`manifest.json`, `icons/` and `src/`).

**Try it:** open [`prototype.html`](prototype.html) in Chrome. It is a working page with
three sample students, and you can open or drop any PDF or photo to mark it. It saves
nothing to Canvas.

---

## 1. The problem

When a student hands in a PDF, Word file or photo, SpeedGrader shows it in Canvas's
DocViewer. Teachers' complaints, from this project and from Instructure's own community:

- **Too many clicks per comment.** You pick the comment tool, click the spot, wait for the
  box, type, and click Save, every time. Highlight needs another click before you can comment
  on it; Instructure has said this is ["by design"](https://community.canvaslms.com:443/t5/Idea-Conversations/DocViewer-Highlight-Tool-Auto-Open-Annotation/idi-p/364526).
- **The comment box is small and sits on the text.** It covers the sentence being commented
  on ([community idea](https://community.canvaslms.com/t5/Idea-Conversations/DocViewer-annotation-usablitilty/idi-p/328992)).
- **Big PDFs can't be read.** Scans with huge pages can't be zoomed out far enough.
- **No quick marks.** There is no ✓, ✗ or point stamp. A checkmark means drawing one.
- **Saved comments don't reach DocViewer.** The SpeedGrader comment library can't be used
  for annotations; teachers copy and paste ([Cedarville CTL](https://ctl.cedarville.edu/wp/canvas-update-speedgrader-comment-library/)).
- **Keyboard shortcuts stop working.** SpeedGrader's keys (J/K next and previous student,
  C, G, R) only work while the grading panel has focus. Clicking into the document to
  annotate turns them off ([Cedarville CTL](https://ctl.cedarville.edu/wp/speeding-up-grading-with-the-speedgrader-keyboard-shortcuts/)).
- **No scoring from marks.** Points have to be added up by hand and typed in.

## 2. What is already shipped (1.39.0)

These live inside DocViewer and only press DocViewer's own buttons
(`src/speedgrader/docviewer-tools.js`, `src/speedgrader/doc-zoom.js`, setting `docViewerTools`):

- Fit page and Fit width buttons beside DocViewer's zoom buttons, remembered for the next file.
- A bigger point-comment box; Ctrl/⌘+Enter saves it; C picks the comment tool.

They have been tested on a mock of DocViewer only, not the real one.

## 3. Why changing DocViewer isn't enough

DocViewer is Instructure's own app, shown in a frame from another site. The extension can
only find its buttons by their labels and press them. It cannot:

- add its own kinds of marks, such as stamps or point values;
- change how a comment is made;
- save annotations itself, because DocViewer has no public API for annotations.

The ideas that stay inside DocViewer are small. In order of value:

1. Your comment snippets in DocViewer comment boxes.
2. Next or previous student from inside the document.
3. One-key tools: V pointer, H highlight, S strikeout, T text, D draw, A area.
4. Highlight opens its comment box straight away.
5. The comment box beside the text instead of over it.
6. Stamps made from DocViewer's free-text tool.
7. A focus mode that hides the grading panel.
8. Jumping to a page or to an annotation.

Every one of these depends on guessing DocViewer's layout. **None of them was judged
valuable enough.** Hence the proposal below.

## 4. The proposal: Gradebook+ Mark up

SpeedGrader gets a **Mark up** button. It opens the student's file in a full-window
markup workspace that belongs to Gradebook+. You mark the file there, and **Send to
student** posts the feedback and the score.

### 4.1 Tools (all in the prototype)

**Written comments**
- **C**, click the spot, type, **Enter**. The box is large (380 × 110 px, 16 px text) and
  opens below the line, so it never covers the sentence. **Shift+Enter** starts a new line
  and **Esc** cancels.
- Comments appear on the page as numbered red pins. They are also listed in the side panel;
  clicking one there jumps to its pin.
- **Saved comments:** suggestions appear as you type, and **Tab** takes the first one.
  "Save for reuse" adds a comment to the list.
- **Placing a saved comment:** click it in the panel, and every click on the page places it.
  That is two clicks per repeated comment, with no typing.

**Quick marks**
- Keys **1–4** pick ✓, ✗, ? and a circle, drawn in red pen.
- Keys **5–9** pick up to five **point stamps**. Each can be any value: +1, −1, −½, +2,
  −0.25, or anything typed.
- **Click a stamp on the page** to change that one mark's value (quick buttons −2 … +2, or
  type it). Changing a stamp in the panel does not change marks already placed.
- **The score adds itself up** from the point stamps. It can count down from full marks or
  up from 0, and is shown large in the side panel.

**Handwriting and stylus**
- A pen that follows pressure, in 4 colours and 3 thicknesses. There is also a highlighter
  (it snaps straight when drawn across a line) and an eraser that rubs out whole marks.
- **When a stylus is detected, the pen always draws and a finger scrolls**, which helps with
  resting your palm on the screen.
- Undo and redo: **Ctrl+Z** and **Ctrl+Shift+Z**.

**Reading big files**
- **Fit page** (F), **Fit width** (W), + / −, and Ctrl+scroll zoom anchored at the pointer.
- Page number and jump. Holding **Space** drags the page with any tool.
- Only pages near the screen are drawn, so very long files stay fast.

**Moving through the class**
- Previous and next student arrows. Each student's marks stay with them.

### 4.2 Settings kept per assignment (in the prototype)

These are saved for the assignment, so every student starts the same way:

- the point stamps and their values;
- "out of" (in SpeedGrader this would come from the assignment's points);
- take off from full / count up from 0;
- pen colour and thickness, highlighter colour;
- Fit page or Fit width, and the starting tool.

"Start new assignments with these too" makes them the starting point for new assignments.
Saved comments are kept across all assignments, with the most recently used first.

### 4.3 What Send to student would do (not built)

1. Make a **marked-up copy of the file as a PDF**. The marks are drawn into the PDF as
   vector shapes, so the file stays about the size of the original.
2. Post **one** submission comment that holds:
   - your numbered comments as text, so the student can read them without opening the file;
   - the marked-up PDF, attached.
3. Put the score into the grade, through the same grade-saving code the gradebook uses today.
4. Optionally move to the next student.

**Trade-off:** students open your marks as an attached PDF, not inline in DocViewer.
DocViewer has no public way for another tool to add annotations, so inline marks are not
possible.

### 4.4 Gradebook speed (question raised)

Attaching a PDF does **not** slow the gradebook:

- To show feedback icons, the gradebook already reads every submission's comments
  (`include[]=submission_comments`, `src/core/canvas-api.js`).
- An attached file only adds its name, size and link to that comment, a few hundred bytes.
  The PDF itself is downloaded only when someone clicks it.
- Send posts one comment per student, the same as typing a comment in SpeedGrader.
- The feedback icon shows only on students you have marked, which shows who is done. A
  switch to hide the icon for Mark up feedback could be added if wanted.

## 5. Working for every teacher and every kind of submission

Each case either works or falls back to DocViewer with a clear message, never a blank
screen.

| Submission | How it would be handled |
|---|---|
| PDF, any size or page count | Pages drawn only near the screen; rotated and odd-sized pages fit. |
| Phone photos (JPG, PNG, WebP) | Turned the right way up; several photos become pages of one document. |
| Word, PowerPoint, Google Docs exports | Opened from the PDF copy Canvas already makes for DocViewer. If that copy can't be reached, the button says to use DocViewer. **Needs checking on real Canvas.** |
| iPhone HEIC photos | Chrome can't show them: "Open this one in DocViewer". |
| Password-protected or damaged files | Same fallback, with the reason. |
| Several files in one submission | Shown together, with the file names between them; one marked-up PDF is sent. |
| Resubmissions | Marks the attempt shown in SpeedGrader. Each attempt keeps its own marks. |
| Group assignments | Feedback follows Canvas's own group-comment rule. |
| Moderated grading | You can mark, but the grade is not entered (it would be a provisional grade). |
| Anonymous grading | You can mark; it uses Canvas's anonymous submission addresses, or turns the grade step off if those can't be used. |
| Text entry, media, URL, external tool | No file, so no button. |
| Very large files (up to Canvas's 100 MB DocViewer limit) | A progress bar and a Cancel button; pages are drawn in pieces. |

**Never losing work**
- Marks are saved on the teacher's computer as they work, for each student and attempt.
  A reload, a crash, or moving to another student loses nothing.
- After sending, reopening shows the same marks so they can be changed and sent again.
- If a send fails partway, it is retried, and comments are read back first so nothing posts
  twice.

**Teachers' computers:** Chromebooks (touch and stylus), Windows pen laptops, and Macs
(trackpad pinch). Both classic and new SpeedGrader, and self-hosted Canvas.

## 6. How it would be built

| Part | Where | Notes |
|---|---|---|
| Mark up button | SpeedGrader page (content script) | Shown only for submissions with a file. |
| Workspace | Extension page (`src/markup/markup.html`) opened over SpeedGrader | Own page, so its styles and libraries never touch Canvas. |
| Reading files | pdf.js, bundled in the extension | Loaded only when Mark up opens. Chrome extensions can't load code from the web. |
| Writing the marked PDF | pdf-lib, plus fontkit and the Caveat font (both open licence) | Draws marks as vectors on the original pages and keeps page rotation. |
| Getting the file | Canvas API: submission with attachments, for the attempt shown | Word files: the DocViewer PDF copy. |
| Sending | Canvas API: upload a comment file, then add the comment with `file_ids`; grade through the existing grade code | The upload goes to Canvas's file store, the same way Canvas's own pages upload. |
| Settings | `chrome.storage`: assignment settings per course+assignment, defaults, saved comments | Saved comments sync with the existing comment snippets. |
| Drafts | `chrome.storage.local`, per student+attempt | Cleared after a successful send (the sent copy stays reopenable). |

**Permissions:** none new are expected. Canvas's own pages upload files from the browser,
so the upload host should accept the extension's request. If Canvas's file store needs
its own host permission, Chrome would ask teachers to approve the update. That has to be
checked on real Canvas before release.

**Size:** pdf.js, pdf-lib and fontkit add about 3 MB to the download. They load only when
Mark up is opened, never on other Canvas pages.

## 7. Unknowns and risks

- **No access to real Canvas from development.** Everything about how SpeedGrader shows
  files and how Canvas stores uploads is from Canvas's documentation and open-source code.
  It must be tried on a real class first.
- **The PDF copy of Word files:** where Canvas keeps it and whether the extension can read
  it is unconfirmed.
- **The file store's cross-site rules:** downloading the student's file and uploading the
  marked copy have to be confirmed on real Canvas.
- **Students' experience:** an attached PDF is one more click for students than inline
  DocViewer marks. It does keep a permanent copy they can download or print, which they
  can't easily get from DocViewer today.
- **Two ways to mark:** teachers can still use DocViewer, so a student could get marks in
  both places. Mark up could note when DocViewer marks already exist.

## 8. Rollout

1. Build it behind a **"Mark up (beta)"** switch, off for everyone except whoever turns it on.
2. Test it on a large set of real-world files: scans, rotated pages, a 200-page PDF, phone
   photos, locked files, several files in one submission. Use the existing test runner plus
   Chromium page tests.
3. Try it in one real class and fix what turns up.
4. Turn it on for all teachers, with a short tour (the existing tutorial system).

## 9. Decisions to make

- Is an attached marked-up PDF acceptable as the way students receive marks?
- Should Send also enter the grade, or only fill the box for the teacher to confirm?
- Should Send move straight to the next student?
- Should the feedback icon show for Mark up feedback (proposed: yes)?
- Who tries the beta first, and in which class?

## 10. Sources

- [DocViewer annotation usability (Instructure Community idea)](https://community.canvaslms.com/t5/Idea-Conversations/DocViewer-annotation-usablitilty/idi-p/328992)
- [DocViewer: Highlight Tool Auto-Open Annotation](https://community.canvaslms.com:443/t5/Idea-Conversations/DocViewer-Highlight-Tool-Auto-Open-Annotation/idi-p/364526)
- [Canvas Update: SpeedGrader Comment Library (Cedarville CTL)](https://ctl.cedarville.edu/wp/canvas-update-speedgrader-comment-library/)
- [Speeding Up Grading with the SpeedGrader Keyboard Shortcuts (Cedarville CTL)](https://ctl.cedarville.edu/wp/speeding-up-grading-with-the-speedgrader-keyboard-shortcuts/)
- [How do I add annotated comments using DocViewer in SpeedGrader? (Instructure)](https://community.instructure.com/en/en/kb/articles/664279-how-do-i-add-annotated-comments-in-student-submissions-using-docviewer-in-speedgrader)
- [What is DocViewer? (Instructure)](https://community.instructure.com/en/en/kb/articles/662751-what-is-docviewer)
- [Canvas@Illinois, DocViewer Issues and Workaround](https://answers.uillinois.edu/illinois/page.php?id=119948)
