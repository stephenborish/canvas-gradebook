# Gradebook+

A Chrome extension (Manifest V3) that fixes the Canvas instructor Gradebook **in place**.
There is no second gradebook, no dashboard, no side panel, no floating toolbar. You open
Canvas, and the gradebook simply behaves the way it should have in the first place.

Everything runs locally in your browser, against the Canvas session you are already logged
into. No API token to paste, no server, no student data leaving your machine.

---

## Install

Install it from the Chrome Web Store (unlisted, so use this link):
**https://chromewebstore.google.com/detail/ijohiadaoippjnjcgnemhcidabnbncfa**

Then open your course gradebook: `https://<yourschool>.instructure.com/courses/<id>/gradebook`.

A store install follows your Chrome profile: with Chrome sync on, it installs itself on every
computer you sign into, and its settings come with it. New versions arrive on their own, but
not instantly: Chrome checks the Web Store for each extension about every five hours, and lets an
extension ask for a check only that often (a check in between answers "throttled" without asking).
The extension spends that one check as early as Chrome allows: it tries when Chrome starts, when you
open a Canvas course and every 20 minutes (a throttled try costs nothing), and installs a new
version as soon as it has downloaded, unless **Copy to other classes** is in the middle of a copy
in one of your tabs: then it waits until the copy is done, checking every minute. Canvas tabs that were already open keep running the old
version until they are reloaded, so they show a small **Gradebook+ was updated · Reload** notice.
**Options → Diagnostics → Updates** shows the installed version, when Chrome last checked and when
it will next, and has **Check for updates now**. To update immediately, open `chrome://extensions`,
switch on **Developer mode** and click **Update**.

If you used an earlier unpacked copy (**Load unpacked** on `chrome://extensions`), remove it
once the store version is installed, or both will run on the gradebook. Its settings don't
carry over on their own: use **Export** on the old copy's options page and **Import** on the
new one first.

It works out of the box on `*.instructure.com`. If your school self-hosts Canvas on its own
domain, open the extension's options page (click the toolbar icon), type the domain under
**Self-hosted Canvas domain**, and click **Enable here**.

For development, **Load unpacked** on `chrome://extensions` (Developer mode on) still works on
a checkout of this repo.

### Making the Web Store upload (one button)

1. Raise `"version"` in `manifest.json`, its only source (the scripts and the options page read
   it from the manifest). Merge it to `main`.
2. On GitHub: **Actions** → **Package for Chrome Web Store** → **Run workflow** → **Run workflow**.
   Tick *Also save as a GitHub Release* to keep the zip permanently under **Releases**.
3. When the run is green (about two minutes), open it and download
   **gradebook-plus-&lt;version&gt;** under **Artifacts**.
4. Upload that zip as it is (don't unzip it): Developer Dashboard → Gradebook+ → **Package** →
   **Upload new package**.

The run first runs the tests and checks that every file the extension loads is in the package and
the version matches in all three places. If anything is wrong, it stops and says what to fix
(open the red run, then the step that failed). The zip holds only `manifest.json`, `icons/` and
`src/`, with `manifest.json` at the top, as the Web Store requires.

To make the same zip on your own computer: `node scripts/package-extension.js`. It writes
`dist/gradebook-plus-<version>.zip` (the `dist/` folder is not committed).

The store listing's text, permission justifications and privacy answers are kept in
`CHROMEWEBSTORE.md`.

---

## What changes in the gradebook

### Instructor feedback indicators (the main event)

A small blue speech bubble appears in every grade cell where **you personally** left a
submission comment. Not "this submission has comments" — the extension compares each
comment's `author_id` against your own user id, so a student's comment or another teacher's
comment does not light up your cell.

- Hover: *You left feedback* or *3 instructor comments*.
- Two or more of your comments show a small count beside the bubble.
- If the student replied after your last comment, the bubble turns hollow and purple and the
  tooltip adds *student replied since*.
- The bubble sits in the cell's bottom-right corner, so a column's bubbles line up in one
  vertical channel down the right-hand edge and a screenful can be read in a single pass.
- Click the bubble to read the whole thread in place, and reply without leaving the gradebook.
  A reply posted here updates the indicator immediately — no page reload.
- Each of your own comments in that thread has a small trash can. Press it once and it turns red
  and pulses while a bar drains (about three seconds); press it again to delete the comment from
  Canvas. Letting the bar run out cancels. Other people's comments have no trash can.
- Hovering the bubble previews the latest comment, and that preview is itself a target: the
  pointer can travel into it, and clicking it opens Canvas's own Grade Detail Tray — the side
  pane — for that submission.
- Indicators survive Canvas's virtualized scrolling; they are repainted as rows and columns
  come back into view.
- A comment, grade or status (Missing, Late, Excused) saved through Canvas's own Grade Detail
  Tray — or in SpeedGrader, in another tab — shows up in the cell as soon as Canvas saves it: the
  extension notices the write and re-reads that one cell, so the bubble and the M/L badge appear
  without a reload. See "Every view stays in step" below.

### One-keystroke statuses

In any editable grade cell:

| Key | Result |
| --- | --- |
| `M` | Missing — pressed again on the same cell, removes it |
| `E` | Excused |
| `L` | Late — pressed again on the same cell, removes it |
| `-` or `--` | Clear — puts the cell back as if it had never been graded (see below) |

Missing and Late are independent, instant flags. Each is a toggle, in exactly the same shape:
pressing the key applies that status, pressing it again on a cell that already carries it takes
the status back off. Neither one ever touches the grade, in either direction, and neither one
ever touches the other — marking a submission Missing does not change a grade already sitting
there.

**Entering a grade never adds a status.** The extension follows Canvas's own rules
(`Submission#missing?` / `late?`) exactly, and those already know the assignment's submission
type:

- Canvas's *automatic* Missing (past due, nothing submitted, on an assignment that takes online
  submissions) disappears by itself the moment any grade is saved, a `0` included. Nothing extra is
  sent.
- Canvas's automatic Missing and Late never apply to **on paper** or **no submission** assignments,
  and automatic Late only applies to work a student actually submitted after the due date.
- A Missing somebody *applied* (with `M`, the Grade Detail Tray or SpeedGrader) stays on a graded
  submission in Canvas. With **A real grade typed over a Missing you applied takes Missing off** on
  (the default, under Grading Input), typing or pasting a grade above zero over it — or saving one in
  the Grade Detail Tray — hands the status back to Canvas (`late_policy_status: null`), and Canvas
  marks the work Late (applying the course's late deduction) only if it really was submitted late.
  SpeedGrader is Canvas's own page: a grade saved there keeps an applied Missing, as in Canvas. It waits for Canvas's own save of the grade to land first, so a value Canvas
  refuses — or an edit you cancel with `Escape` — never changes anything. A `0` (or fail /
  incomplete) leaves an applied Missing on: a zero is how missing work is recorded. Turn the setting
  off and grades never touch a status at all.

**Clear (`-`) puts a cell back exactly as if nobody had graded it.** It removes the grade, any
excusal, and any Missing or Late somebody applied, and hands the status back to Canvas
(`late_policy_status: null`). Canvas's own due-date rules then decide what the cell shows, the same
as for every cell nobody has touched: work that is past due and not handed in shows Canvas's
automatic Missing again (on assignments that take online submissions), work handed in after the
due date shows Late, and anything else shows nothing. Earlier versions set "no status"
(`late_policy_status: none`) instead, which switched Canvas's automatic Missing and Late off for
that submission for good, so a cleared cell whose work never came in could never show Missing
again. To take a Missing off without touching the grade, press `M` on the cell instead.

Earlier versions marked the work **Late** whenever a grade was typed over any Missing, a second or
more after Canvas's own save and without regard to the submission type; that is gone.

Typing a grade and then pressing `M` (before leaving the cell) saves that grade with an applied
Missing off — `M` is you saying "not missing". Taking an applied Missing off (this, or pressing `M`
again) never pins "no status" on work the student actually handed in: the status goes back to
Canvas, so work submitted after its due date is Late again, with its deduction. Pinning "None"
(which is what the Grade Detail Tray's and SpeedGrader's *None* do) switches Late off for good.

`L` sends how late the work really was (`seconds_late_override`), exactly as Canvas's own tray does
when you pick Late there. Without it Canvas counts an applied Late as 0 seconds late and deducts
nothing.

Adding a comment never touches a status: Canvas's comment write leaves it exactly where it was.
(Earlier versions put Missing back whenever a comment's answer came back without it — which also
re-marked Missing that had just been removed in SpeedGrader or the tray.) Canvas's answer to a
comment is now taken as the current truth for the cell's status too.

Typed grades are saved by Canvas's own editor and nothing else — the extension never sends a
second copy of a grade you typed.

Only a status *somebody applied* can be toggled off — Canvas reports `missing` (or `late`) for
anything merely past its due date and not handed in, and a first `M` (or `L`) on such a cell
still applies the status rather than flipping it.

These are writes to the Canvas record, not local decoration. `M` sends
`late_policy_status=missing` (removing it sends `null` for work the student handed in, so Canvas
can mark it Late again, and `none` for work that was never handed in), so the submission reads as Missing
everywhere — the Grade Detail Tray, SpeedGrader and the student's own grades page — not only
here. Canvas's editor is closed without committing anything of its own first, so there is never
a second, plain grade write racing ours. The response is then checked: if the status did not
take, it is requested once more on its own, and if Canvas still refuses (a course late policy
can override it) you are told, rather than being left with a silent no-op.

A plain `0` stays an ordinary zero — it never becomes Missing. On letter-graded and
GPA-scale assignments a bare `A`–`F` is treated as the letter grade it is, and the shortcuts
are available as `MISSING`, `EX`, `LATE` instead.

**The designation appears the moment you press the key.** Canvas colours its late / missing /
excused cells, computes its Total and draws the Grade Detail Tray from its own in-page store,
which a write to the Submissions API never reaches. So the extension paints the status itself,
from the record it holds, the instant a key is pressed — and then hands Canvas's answer to
Canvas's own store, through the same method Canvas's tray and its Curve Grades / Set Default Grade
dialogs use (`updateSubmissionsFromExternal`). Canvas's cell, its status icon, its Total and the
Grade Detail Tray (redrawn if it is open on that submission) all show the new grade and status
without a reload, and Canvas's own editor compares your next edit against the right value.

Missing and Late are drawn as a plain, bold letter in a solid circle at the top-left of the cell —
a red **M**, a yellow **L** — rather than a tint, so the two can never be mistaken for each other
or missed at a glance; it shows whenever the submission is Missing or Late by our own record, full
stop, whether or not Canvas's own colour has caught up with it yet. Excused still gets a tint plus
a coloured bar down the leading edge, and that one *does* stand down once Canvas is already
painting the same status (including a custom status colour set in Canvas), so a gradebook Canvas
has caught up with looks exactly as it always did. Statuses the extension does not manage —
dropped, extended, Canvas's resubmitted shading — are never touched, and a column whose
submissions have not loaded yet is left completely alone rather than being declared status-free.

### Post grades from the column header

With a manual posting policy — or after hiding grades by hand — Canvas keeps a grade to itself:
you can see the score in the grid while the student still sees nothing. Canvas says so with a
small crossed-out eye in the column header, and hides the fix in that column's `⋮` menu.

Any assignment column currently holding grades students cannot see grows a **Post** button in
its header, labelled with how many are waiting (`Post 12`). Press it and that column's grades
go to the students immediately — the same action Canvas's own tray performs, through Canvas's
own `postAssignmentGrades` mutation. Canvas posts in a background job, so the extension waits
for that job, re-reads the column, and the button disappears by itself once nothing is hidden.

Canvas's submissions endpoint can lag its own posting job by a second or two, so a column that
still looks untouched on the first re-read is read again on a short backoff rather than believed.
If it still has not caught up, the extension reports what Canvas actually told it — the job
finished, the grades are posted — instead of the count it can currently see. (Reporting that
count is what used to produce a false *0 of N grades posted* on a post that had in fact
succeeded.) It does not overwrite the column on the strength of that: another instructor can
hide a column during the second or two a post takes, and then the read is simply right, so the
grid keeps showing what Canvas last said and one more re-read a few seconds later settles which
case it was. A job the extension stopped waiting for is reported as still running, which is what
it is — and rather than leaving it there, the extension keeps quietly re-checking that column in
the background, on a growing backoff, until it catches up or about ninety seconds have passed.
Posting never requires a reload to show its true result; only a refusal from Canvas is reported
as a failure.

Every one of those re-reads happens without disturbing the rest of the column while it runs: the
status badge, comment bubbles and the hidden-grade bar on every cell in it keep showing exactly
what they showed before Post was pressed, because the model never forgets it has already loaded
that column just because it is re-reading it. (It also never asks Canvas for comments on any of
these re-reads, since posting has no use for them - one fewer thing every column-wide read has to
carry, on the one action this extension most wants to feel instant.)

Three things it deliberately does not do:

- it never appears on a column with nothing to post, so the button is a statement of fact about
  that column rather than decoration;
- it posts graded submissions, plus ungraded ones that hold a comment from you, exactly like
  Canvas's own default (under a manual posting policy Canvas hides comments until the submission
  is posted, so a note on an ungraded cell also counts toward the button). Students with neither
  a grade nor a comment are not handed an empty grade;
- it never guesses: a column whose submissions have not loaded, or a Canvas build that does not
  report whether a grade is posted, shows no button at all.

Turn it off with *Show a Post button on columns holding grades students cannot see yet* in the
options page.

### Spreadsheet navigation

`Enter` / `Shift+Enter` move down / up. `Tab` / `Shift+Tab` move right / left. Arrow keys move
between grade cells. The extension only assists when Canvas's own handling didn't already
move the cursor, so nothing is double-handled, and typing in a search box or a comment box is
never hijacked.

### Paste a block of grades

Copy a range from Excel or Google Sheets, click the top-left destination cell, and paste.

- newline = next student, tab = next assignment
- `M`, `E`, `L`, numbers, percents and blanks are understood everywhere; letter grades only
  on letter-grade and GPA columns, and `complete`/`incomplete`/`pass`/`fail` only on
  complete/incomplete columns. Blanks are skipped rather than clearing an existing grade — a
  blank *first* cell included, so every value still lands on its own student
- a single space-separated line (`5 5 M 4 E`) is read as a column, which is what you mean when
  you type it by hand
- the mapping is validated **before** anything is written: if any cell would land on the Total
  column, past the end of the roster, or on a value that isn't a valid grade for its column, the
  whole paste is refused and nothing changes
- every target row is read live from the grid just before writing, so a re-sort or a filter
  change can never send a pasted grade to whoever *used* to sit on that row; if a row can't be
  confirmed, the paste is refused
- one confirmation dialog for large operations (default: more than 25 cells), and for any
  multi-cell paste that would replace a grade already there
- pasting only counts when you're working in the grid; a paste while focused elsewhere on the
  page is left alone

### Multi-cell selection

`Cmd`/`Ctrl`-click cells to add them to a selection; `Shift`-click to extend a rectangle. A plain
click doesn't select anything of its own, but it still sets the point the *next* Shift-click
extends from, the same way a spreadsheet works — so clicking either end of a range first and
Shift-clicking the other always builds the same rectangle, in either direction. Then press `M`,
`E`, `L`, or type a number and press `Enter` to apply it to everything selected. `Escape` clears
the selection. No toolbar appears; the selection is just an outline on the cells.

Grades entered this way are saved straight to Canvas and handed to Canvas's own in-page store,
so Canvas's cells, Total and Grade Detail Tray show them at once. Until Canvas's store confirms it
holds a saved grade, the extension draws that grade over the cell — including the cell you
Shift-clicked, which Canvas treats as its active cell — and the overlay goes as soon as Canvas
confirms. Open one of those cells to change it and the editor starts from the grade Canvas actually
has. Whatever you type replaces it: if Canvas would still skip it as "unchanged" (typing back the
value the cell had before the bulk entry, on a Canvas build where the hand-off could not happen),
the extension saves it instead.

Press `C` with one or more cells selected to add the same comment to every one of them at once —
one small dialog, one Save, written as your own comment on each selected submission individually
(so each student's thread reads exactly as if you'd typed it there yourself). `/snippet` + `Tab`
works in it too.

### Student name + Total, frozen together

On by default: Canvas's own Total column is moved right after the student name, wherever it
was before, and stays visible no matter how far right you scroll. The extension does this with
Canvas's own "Move to Front" action on the Total column - nothing is drawn, copied or
recalculated, so the Total you see is always the one Canvas itself calculates in the gradebook,
including Canvas's own warning icons.

The setting decides where Total sits, every time the gradebook redraws. While it is on, a Total
moved away (say, with "Move to End" in its `⋮` menu) is moved straight back. Turn the setting
off under Options → Appearance and Total goes back to the far right, Canvas's default, using
Canvas's own "Move to End". Canvas saves either move as your column-order preference for the
course. If Canvas isn't showing a Total at all (hidden in its View options, or a grading-period
view without one), there is nothing to move.

How the Total reads (Options → Appearance):
- **Rounded to one decimal place**: 86.02% shows as 86.0% (half up - the same rounding the letter
  grade uses). Canvas's own number is untouched underneath; only what is painted changes.
- **Hover for the letter grade**: a tooltip shows the letter (from your letter-grade scale) and
  the points earned / possible; the cell keeps showing the percentage. The tooltip closes as soon
  as the pointer leaves the Total. Canvas's own Total tooltip is hidden.
- **Threshold icons**: a Total at or below a percentage you set gets an icon beside it - by
  default a **red alert (!) at 70% or below** and a **yellow flag from 70.1% to 77%**, compared on the rounded Total. The cell itself is not tinted. The icons are
  drawn by the extension as SVG, not emoji, so they look the same in every browser. Under Options →
  Appearance, change each threshold, pick its icon (alert, warning, eye, megaphone, flag or arrow)
  and one of nine colors or any **Custom color…**, add or remove thresholds, or turn flagging off; a
  summary line spells out which ranges get which icon. When a Total falls under more than one
  threshold, the lowest wins.
- The **Total** header always shows the whole word, however narrow the column.

### The hidden Test Student stays out of your averages

Canvas's Student View "Test Student" is a real enrollment, and whatever sits in its row counts
wherever Canvas averages a column. The row is hidden by default (*Hide the Test Student row*),
and because you can no longer see it, nothing is allowed to fill it in behind your back:

- Canvas's own Enter and arrow-key navigation can no longer walk into the hidden row and take
  the next grade you type: the cursor steps straight past it to the next real student, in the
  direction you were moving. Any keystroke that would edit a Test Student cell (a grade, `M`,
  `E`, `L`, a paste) is stopped, and an editor that opens there is closed without saving.
- Shift-click ranges skip the row, and a paste that would put a value on it is refused with a
  message saying so. The extension's own writes never target it.
- Grades that get there anyway — Canvas's automatic missing-submission policy gives the Test
  Student zeros as due dates pass — are found and cleared automatically in the background when
  the gradebook opens, with no prompt. Clearing empties the grade, removes any excusal, and sets
  "no status" so the missing policy cannot put the zero straight back. (This is the one place
  "no status" is set, and only ever on the Test Student.)
- Only the Test Student is ever cleared this way. Its user id comes from the course's Student View
  enrollment, and each entry Canvas returns must say it is one; anyone on the course's real
  student roster is skipped whatever that read says; and if more Test Students come back than a
  course can have, nothing is cleared at all.

Canvas's own whole-column actions (Set Default Grade, Curve Grades) can still reach the Test
Student; anything they put there is caught the next time the gradebook opens. With the row
shown, none of this applies — it is your row to edit.

### Submission indicator, one click from SpeedGrader

Every grade cell for an assignment Canvas accepts online shows a small badge in its top-right
corner: **solid green** means the student has handed something in, **hollow grey** means they
have not. The glyph tells you what kind of thing the assignment wants — a file, a text entry, a
URL, a media recording, a discussion post, a quiz — so a column reads in one pass. Hovering
gives you the submission time and the attempt number.

Clicking the badge opens **that student's submission in SpeedGrader**, in a new tab, so you keep
your place in the grid. It is a real link, so cmd-click, middle-click and "copy link address"
all behave the way you'd expect.

Assignments marked *on paper* or *no submission* get no badge at all: there is no such thing as
a missing online submission for those, and a grid full of hollow badges on them would be noise
that is also wrong. A cell whose column has not finished loading shows no badge either, rather
than claiming "nothing submitted" when the truth simply hasn't arrived.

### Open a submission by double-clicking its cell

Canvas puts a small arrow button inside a grade cell while you are editing it; that arrow opens
the Grade Detail Tray (or SpeedGrader, depending on your Canvas). **That arrow is now hidden**,
and double-clicking anywhere in the cell opens the tray instead — a whole-cell target rather than a
~14px one, and the cell gets its width back.

Canvas's own arrow opens the tray *without* saving what is still typed in the cell, so typing a
grade and then opening the tray used to show the grade from before the edit. A double-click now
first saves what you typed — Canvas's own save, exactly as Enter would make it — and then has
Canvas's own Gradebook open the tray, which shows the new grade straight away (pending, then
saved). Where that is not possible, Canvas's own arrow is clicked as before, so nothing about what
it opens is reimplemented or guessed. The button is only hidden, never removed, and only while
double-click is switched on, so the action can never become unreachable; if Canvas ever ships
markup where the button can't be found, double-click falls back to opening SpeedGrader for that
exact submission rather than doing nothing.

### Find a student across every course you teach

Next to the course switcher in the Canvas breadcrumb, on every page inside a course (the
gradebook, Assignments, Modules, a page, the course home, ...): **Find student**. Type a name, pick
the student — the list shows which course each match is in — and Canvas opens that course's
gradebook with their row scrolled to and briefly highlighted. If the student is in the gradebook
you're already looking at, it just scrolls there without reloading anything.

Matching is by word, in any order, so "tommy newnam", "newnam tommy" and "new tom" all find the
same student.

Rosters are read from Canvas the first time you open the search — never on page load, so a
teacher who doesn't use it never pays for it — a handful of courses at a time, and are held **in
memory for that page only**. They are lists of real students' names, and this extension does not
write those to the device; open the search in a new tab and it reads them again.

### The Dashboard: find a student, and your classes in the order they meet

Canvas's Dashboard (its home page) gets two additions, each with its own switch: *Find a student*
under **Course & Domains** (on by default) and *Order my Dashboard cards by when each class meets*
under **Class Schedule** (off until the teacher turns it on):

- **Find a student** — a search box in the *Dashboard* heading's row, on the title's line beside
  Canvas's options (⋮) button. It is the same search as
  the breadcrumb's *Find student*: type a name, and every class that student is in is listed; pick
  one and that class's gradebook opens on their row. Rosters are read only once you click into the
  box, and are never saved. Shown only to someone who teaches a course.
- **Classes in the order they meet** — with a class calendar connected (see *Class schedule*
  below), the course cards are put in the order today's classes meet: your first class is the first
  card, then the next, and each card shows when its class starts and ends ("8:05 – 8:50 AM"). On a day with no classes (a weekend), the
  next school day's order is used. A course you don't teach that day (an A/B rotation) comes right
  after that day's classes, in the order it next meets, with that day and time on its card ("Tue
  2:00 PM"); a course the calendar never names in the next two weeks (one whose semester hasn't
  started, an advisory) goes to the very end, in Canvas's own order. The order changes on its own as the day changes.
- **Lock a card in place** — click a card's time to choose **Order by class time** (the default),
  **Always first**, or **Always last**. A locked card keeps that place every day, whatever the
  calendar says — useful for a homework block or study hall that is on the calendar before every
  class but that you never open in Canvas. A locked card shows no time; point at it (or at any card
  with no time) to get a small lock button that opens the same choices. The choice is saved with your
  other Gradebook+ settings, so it follows you to other computers.

With **no calendar connected, the cards are left exactly as Canvas shows them.** The new order is
for display only: Canvas's own saved card order (the one dragging a card changes) is never
touched, so switching this off or disconnecting the calendar puts Canvas's order straight back.
Cards are matched to calendar events by name the same way the class schedule panel does ("AP Bio
P1" is "AP Biology - P1"; section numbers must agree). A card nickname counts too.

### Compact, readable layout

Assignment columns are narrowed to ~110px with two-line wrapped, centered titles and centered
points. Every grade sits in the middle of its cell both horizontally and vertically, in tabular
figures so a column of numbers lines up digit for digit; student names stay left-aligned and
vertically centered, and are no longer underlined (they are still links to that student's
grades page - hover turns them Canvas blue). The row under the pointer lights up across the
frozen pane and the scrolling pane together. The header gets
a gradient and a brand-coloured rule so it reads as a header, and Canvas's bare grade input
becomes a properly inset, centered, focus-ringed box instead of a browser-default text field
jammed against the cell borders.

Every one of those highlights is painted as a tint *over* Canvas's own cell colour, so the
pale blue behind a Late grade, the pink behind a Missing one and the yellow behind an Excused
one all still show through.

Canvas's utility strip (student
and assignment search, filters, Sync, Import, Export, View Options) is collapsed
along with the empty wrappers it leaves behind, and the grid takes the full height of the window.
Canvas's own gradebook-settings gear collapses with the rest of the strip, and a **gear** appears
in the breadcrumb instead, right after **Find student**. Clicking it opens Canvas's own Gradebook
Settings, exactly as Canvas's gear does. Its **View Options** tab holds **Arrange By**, which sorts
the assignment columns by due date, name, points or module (or keeps your own drag order); late
policies and the grade posting policy are there too. It doesn't copy Canvas's settings: the click goes to Canvas's own hidden gear, so
Canvas opens its own dialog and saves your changes itself, and the utility strip stays collapsed.
The breadcrumb gear only shows while the strip is collapsed, so there is never a second one.

Gradebook Settings closes when you click anywhere outside it, as well as with its **X**. Clicks in
its own drop-down lists don't count as outside. If you've changed something and not applied it
yet, a click outside doesn't throw the change away: the panel stays open, and its **Apply
Settings** and **Cancel** buttons pulse to show the two ways out.

(An earlier version kept Canvas's gear visible and moved it next to Apply Filters. It could only be
moved after Canvas had laid out the toolbar, so the gear drew in its usual spot first and then
jumped, again and again as Canvas redrew the toolbar. The breadcrumb never moves.)

Press **Alt+Shift+H** to bring Canvas's controls back for the current page. Turn the whole
behaviour off permanently in the options page.

One smaller, unconditional cleanup applies regardless of that setting: Canvas's own "keyboard
shortcuts" icon button is always hidden.

### Analyze Scores, for a column or the course Total

Every assignment column's `⋮` menu has an **Analyze Scores** item. It opens a panel showing the
mean, median, standard deviation, range, the five highest and five lowest students, and a
histogram grouped by the letter-grade cutoffs under Options → Appearance. Blank and excused cells
are counted but left out of every figure (a blank is not a zero). Anonymous and moderated
assignments don't get it, since the lists name students.

The **Total** gets the same panel: use **Analyze Scores** in the Total column's `⋮` menu. The
figures are Canvas's course scores as its API reports them: Canvas's own weighted scores,
with the same grading-period filter, shown as percentages. Each student in the highest/lowest
lists also gets their letter grade. Students with no graded work yet are counted but not included
in the figures, and the Test Student is never included.

### Delete Assignment, from the column menu

The last item in every assignment column's `⋮` menu is **Delete Assignment**, in red. It asks
first. The confirmation names the assignment and says how many students have turned it in or been
graded (the Test Student isn't counted), and whether a quiz or discussion is deleted with it.
**Cancel** has the focus, so Enter or Esc never deletes. After a delete, the gradebook reloads,
waiting first for any grades still being saved, and offers **Undo** for ten minutes. Canvas keeps
deleted assignments with their submissions, so one can also be brought back later from the course's
**Restore Deleted Items** page (`/courses/<id>/undelete`). Canvas's own rules still apply: it refuses
an item locked by a Blueprint course, for example, and the reason is shown in the dialog.

In a course linked with other classes (**Copy to other classes**), the dialog also lists each class
that has a copy, marking those where students have turned it in or been graded, under **Also delete
it from your other classes**. That box starts unticked. Only real copies are listed, never a
same-titled item that came from elsewhere. Ticked, the button reads **Delete from 3 classes**, the
copies are deleted only after this one is, and **Undo** brings every one of them back.

### Student overview, one click on a name

Click any student's name in the gradebook and a panel opens with everything that says how that
student is doing, in three tabs. Cmd/Ctrl/Shift-click (or middle-click) still opens Canvas's own
link. **←** / **→** step to the previous / next student without closing; **Esc** closes.

**Overview**
- Their current grade (Canvas's own current score and letter) in the header, with when they were
  last active (with the time, e.g. "Last active today at 7:50 PM") and how long they have spent
  in the course.
- Tiles for **Missing** (and the points outstanding), **Late** (and what share of submitted work
  that is), **on-time rate**, **average score** against the class median, **needs grading** and
  **last active**. Each tile jumps to the details.
- **What stands out**: a short, ranked list of things worth noticing — several missing
  assignments, a high late rate and how late it typically is, no Canvas activity for a week,
  scores trending up or down, running above or below the class median, fewer page views than
  most of the class, a student reply to your feedback still unanswered, a habit of submitting in
  the last two hours or late at night, an on-time streak or a run of missed work.
- The **submission record** as one bar (on time / late / missing / excused) with counts.
- **Average by category** for each assignment group, its weight, and a marker for the class
  median in that category.

**Assignments**
- **Copy List of Missing/Late Work**: a single button that opens to show exactly what will be
  copied. Pick **Both**, **Missing** or **Late**, untick any assignment to leave it off, choose
  whether to include links, check the preview, and press **Copy**. Each assignment is listed with
  its name, due date and time, how many days overdue (or when it was turned in and how late), and
  the points; the student's name is left off, so it reads naturally under your own greeting. It
  pastes as a table with linked assignment names into Gmail, Outlook, Docs and Word, and as plain
  lines into a text or Canvas message, ready for a parent, a counselor or the student. **Copy list
  of missing/late work** in the panel's footer opens it from any tab.
- Missing work, each with its due date, how many days overdue and the points at stake.
- Late work, each with how late it was, plus how many late submissions were under an hour, up to
  a day, 1–3 days, 3–7 days or over a week late.
- What is coming up in the next two weeks and not yet submitted.
- Every assignment in one table — due date, status, when it was submitted (and how early or late),
  score and the class median with the difference — filterable to Missing, Late, Submitted, Needs
  grading, Upcoming or Resubmitted, and searchable by name, module, assignment group or date
  however you type it (`lab`, `Unit 2`, `Homework`, `Oct 12`, `10/12`, `2026-10-12`, `Monday`).
  Each row shows the module(s) and group it sits in.
- An assignment's name opens the assignment itself. The button at the end of each row goes to the
  student's work, wherever it lives:
  - handed in to Canvas: **View work** opens their submission in SpeedGrader;
  - an external tool (Turnitin, Edpuzzle, Google Assignments, DeltaMath, ...): **Open in Turnitin**
    (and so on) launches the tool on *this student's* work, through the same Canvas launch
    SpeedGrader uses. When the tool keeps no per-student link, it opens the tool's teacher view
    for that assignment;
  - on paper or no submission: no button, since there is nothing online to open.
  The names in the Late work list follow the same rule.

**Activity** (from Canvas course analytics, when the course has it)
- Page views and participations, each with the student's percentile in the class and the class
  median; time in the course against the class; page views in the last 7 days; active days in the
  last 30.
- A calendar of daily page views over the last 16 weeks, and page views by day of week and by hour.
- When work gets submitted: by hour of day, how far ahead of the deadline on-time work arrives,
  and how much lands in the last two hours.
- The feedback conversation: your comments, the student's, resubmissions, and any student reply
  still waiting on you.
- **Course material by module**: the course laid out the way students meet it. Each module, in
  Canvas's order, lists its items (pages, assignments, quizzes, discussions, files, links, with the
  module's own text headers) and says for each whether this student **Opened** it (views, time where
  Canvas shares page views, last opened) or **Not opened** it, from their Access Report. Every Studio
  video sits right under the item it is embedded in, with what share of it the student watched and
  how many classmates watched any of it. Each module's header carries its tally (*3/7 opened*,
  *1/4 videos watched*, with a coloured bar), so a module can stay folded until it needs a look;
  **Expand all** / **Collapse all**, and the folding is remembered. Chips show only what is
  **Not opened**, **Videos not watched** or **No video data** (a matching video brings its item along,
  dimmed). After the modules: **Not in a module** (what the student opened outside them, and items
  holding a Studio video that isn't in a module), then, folded and not counted, **Studio videos not
  posted in Canvas** and **Students' own recordings** (videos students embedded in submissions or
  discussion replies, which Studio copies into the course). Course areas (home, grades, ...) are one
  line, *Also visited*. Pictures shown inside pages (a banner on the course home) are left out:
  Canvas logs one each time the page opens.
- Studio videos: copies of one video (the same title and length, even as two Studio media: a
  YouTube video added twice, or the copies a course copy makes) are one video, and an embed copied
  in from another class joins them. An embed Studio won't read, with no such copy, says why: *No
  access in Studio* (another course's or someone else's library) or *Not found in Studio* (it no
  longer exists).
- On the **Assignments** tab, an assignment with a Studio video embedded in it shows this student's
  status for that video right by its name (*Video watched*, *Video 47% watched*, *Video not
  watched*), and the **Video not watched** chip lists the assignments whose video they haven't
  finished.
- **Assignments never opened**: the assignments, quizzes and graded discussions the student never opened, past due first.
- One search box at the top of the tab finds videos and course content by name, type
  (`video`, `file`, `quiz`), module, or the assignment a video is embedded in. While searching, the
  charts step aside so the matches sit right under the box. The query carries over to the
  Assignments tab's search and back.

Statuses are Canvas's own (`missing`, `late`, or a status a teacher applied). Excused work is left
out of every rate and average, and a blank is never a zero. The average shown is points earned over
points possible on graded work; the header's grade is Canvas's, with your weighting and drop rules.
If Canvas analytics is off for the course, the Activity tab says so and still shows last activity
and time in the course from the enrollment.

Everything is read from Canvas when the panel opens — that student's submissions and comments,
their analytics, the course's assignment groups — and held in memory for that page only.

It is built to open fast and to keep working on a poor connection:

- **Reading starts before the click.** Resting the pointer on a name starts reading that student;
  once a panel is open, the other tabs' data and the previous and next students are read in the
  background at low priority, so switching tab or pressing **←** / **→** is usually instant. Open a
  tab before its background read has finished and it is read again at high priority, rather than
  waiting its turn.
- **The panel goes first.** Its reads jump the gradebook's shared request queue (and have two
  reserved slots), so they never wait behind the background loading of every column. Background
  prefetches go last.
- **Long lists are read in parallel.** Where Canvas numbers its pages, up to four pages are
  requested at once instead of one after another (more would only invite Canvas's rate limiting).
- **Nothing hangs.** A read Canvas hasn't started answering within 20 seconds is abandoned and
  retried, like any dropped connection. Once the answer is arriving, a large list on a slow
  connection gets a minute to finish, so a slow download isn't mistaken for a stall.
- **Failures are local, and say so.** If analytics, the Access Report or the profile can't be read,
  that section says *Couldn't … just now* with its own **Try again**, instead of claiming the
  course doesn't offer it; the rest of the panel is unaffected. Only that part is read again next
  time, not the whole student.
- **Earlier data is shown at once.** A student read in the last 90 seconds opens from memory;
  after that, the earlier read is still shown immediately while a fresh one arrives. If the fresh
  read fails, the earlier one stays, with a note and **Try again**.
- Data arriving in the same frame is drawn once, so the panel doesn't flicker as pieces land. Turn it
off with *Clicking a student's name opens their overview* in the options page.

### Copy the class roster

The **Student Name** column's `⋮` menu has a **Copy Roster** item. It opens a panel with every
student in the course (the Test Student is never included), on two tabs:

- **Email addresses** - pick Students, Parents & guardians (the family members linked in Canvas,
  which Canvas calls observers), or both, and how to separate them: commas (Gmail), semicolons
  (Outlook) or one per line. The full list shows exactly as it will paste; **Copy emails** copies it,
  ready for a To: or Bcc: field.
- **Roster table** - the whole class in one scrolling table. Pick the name layout (*First Last*,
  *Last, First*, separate First Name / Last Name columns, or First, Last, Email on one line), the
  sort (last or first name), and the columns: the student's email, and each student's parents' and
  guardians' names and/or emails (numbered columns, Parent/Guardian 1, 2, ..., blank where a
  student has none linked). **Copy table** pastes as a formatted table in Google Docs, Word and
  Gmail, and as columns in Sheets or Excel; **Download CSV** saves the same table. *Include header
  row* sits beside those two buttons.

Names are split using Canvas's own "Last, First" sort name. Emails are whatever Canvas lets you
see for each student; the panel says how many have none. Parents and guardians are only read from
Canvas when you ask for them. Your layout choices (and the tab you were on) are remembered as a
setting; the roster itself is not.

### Which grades the student can actually see

Every cell holding a grade that is still hidden gets a coloured bar down its left edge — exactly
the grades that column's **Post** button would post, so a column can be scanned without reading
the header count.

The bar is also the answer to a question the gradebook otherwise cannot show you: Canvas keeps a
submission *posted* once it has been posted, so changing an already-posted score reaches the
student straight away and there is nothing left to post. That is Canvas's own behaviour, not
something this extension does — but from the grid it looks identical to changing a hidden grade.
No bar means the student can see it.

Turn it off with *Mark cells whose grade the student cannot see yet* in the options page.

### Resubmission indicator

A small purple corner wedge in the cell's bottom-left means the student resubmitted after you
graded — Canvas's own `Submission#resubmitted?`: a real student submission that is waiting to be
graded again (`grade_matches_current_submission` false). Canvas only sets that when a student
submits over an existing score, so on-paper and no-submission work, and excused cells, never show
it.

### Tutorials, one per part

Gradebook+ teaches itself in seven short tutorials, each run live on the teacher's own pages (a
spotlight on the real element, a card beside it) and each tracked **on its own**: finishing or
skipping one never hides another.

| Tutorial | Runs on | Covers |
|---|---|---|
| Grading basics | gradebook | comment bubbles, submission badges, `M`/`L`/`E`, spreadsheet entry and paste, the column **Post** button |
| Student overview | gradebook | opens a real overview: the tiles, *What stands out*, *Copy List of Missing/Late Work*, the Activity tab, Profile's *Parents & guardians* |
| Gradebook tools | gradebook | the frozen Total, **Analyze Scores** and **Copy Roster**, **Switch course**, Find student, the breadcrumb gear |
| Comment snippets | options page (Comment Snippets tab) | `/name` + `Tab`, adding a snippet, the test box, SpeedGrader draft protection |
| Copy between classes | course home | linking classes with **Copy to other classes**, copying, **Compare classes** |
| Make groups | People page | the **Make groups** button, its three steps, **Arrange students** and **Copy to…** |
| Class schedule | options page (Class Schedule tab) | what it does in Assign To, then a guided calendar connection |

- **After a fresh install** the first gradebook shows a welcome card listing all seven; the teacher
  picks one or closes it.
- **While the teacher keeps watching**, each tutorial still unseen is offered with a small card in the
  corner of the page it runs on, one at a time: **Show me** or **No thanks** (or `×`). The two that run
  on the options page are offered on the Canvas page they are about: Comment snippets on the
  gradebook, Class schedule on the course home page. SpeedGrader itself never shows a tutorial, since
  the teacher is mid-grading there.
- **Turning them down once is for good.** Closing the welcome card without picking a tutorial,
  **No thanks** or `×` on an offer, or leaving a tutorial part-way (`Esc` or `×`) means no tutorial
  is offered on its own again: not in another tab, not after an update, and not when a new version
  adds a tutorial. They stay in the options page's **Tutorials** list.
- The last card of each tutorial offers **Next:** the next unseen one.
- In a tutorial, `←` / `→` move. Stops marked **Try it** let the click through; the card folds into
  a small pill until **Next**.
- Progress is kept: a reload carries on from the same stop.
- **Tutorials** in the options page's sidebar lists every tutorial with **Show me**, and **Show the
  welcome card again** resets them all and turns the offers back on.
- Updates never show a welcome card or bring tutorials back. A record saved before this rule existed
  counts as turned down once its welcome card was closed, and a record from the old single tour keeps
  what it had finished and offers nothing more. An install from before the tour existed is offered
  nothing on its own.
- While a card is up on a Canvas page, keystrokes outside it are held back, so an `M` or a digit
  can never land in a grade cell behind it. SpeedGrader never shows any of it.
- The words live in `src/tour/tour-content.js`, whose header has the writing rules: a plain title,
  instructions in the order the teacher does them, button names exactly as on screen, nothing the
  teacher can already see, and at most two sentences or three bullets
  (`tests/test-tour-state.js` checks the length and a list of labels).

The tour is drawn in a shadow root, so Canvas's stylesheet and the extension's own never reach it.
It lives in `src/tour/`: `tour-state.js` (the tutorials, which are seen or skipped, and what to
show on a page), `tour-content.js` (what each stop says and points at) and `tour.js` (the spotlight,
the cards and the corner offers). Only `tour-state.js` is a content script: on a course page where the tour is wanted it
asks the service worker to inject the other two into that tab, so the rest of the time the tour
costs a single storage read. `background.js` imports the same file, so the stored record is defined
once. The spotlight follows its element on scroll, on resize (a `ResizeObserver`) and on a slow
heartbeat, never with a per-frame loop.

### Every view stays in step

A grade, status or comment is the same wherever you look at it — the grid, the Grade Detail
Tray, SpeedGrader — and you never have to reload a page to see a change made in another one:

- **Gradebook → Grade Detail Tray.** Everything the extension saves (keyboard statuses, pastes,
  multi-cell entry, comments) is handed to Canvas's own in-page store, which the tray is drawn
  from; an open tray on that submission is redrawn, and re-reads its comment thread when a comment
  was added or deleted. A grade typed in the cell and then double-clicked is saved before the tray
  opens (see above).
- **Grade Detail Tray → Gradebook.** Canvas saves those itself; the extension notices and re-reads
  the cell so its own badges and bubbles agree.
- **SpeedGrader → Gradebook.** A grade, status or comment saved in SpeedGrader (classic or the
  newer platform SpeedGrader) is announced to the gradebook tabs of that course, which re-read that
  submission and hand it to Canvas's store — cell, Total and tray included. A column-wide change
  (posting grades, Canvas's Set Default Grade / Curve Grades) re-reads the column.
- **Gradebook → SpeedGrader.** A SpeedGrader opened afterwards always loads what Canvas has. One
  that is already open on the submission you changed is told to refetch it — the same message
  Canvas's own code sends the platform SpeedGrader. Classic SpeedGrader has no such hook, so it
  shows a notice with a **Reload** button instead (unsent comments are kept by the draft
  protection).
- **Coming back to the gradebook tab** (or its window) re-reads the columns on screen, at most every
  15 seconds, and hands anything that changed to Canvas's store — this covers changes no tab could
  announce, such as another teacher grading or a student submitting.

A grade you are in the middle of typing is never disturbed: a change for that student's row waits
until you finish (or, if you leave the edit unsaved for half a minute, skips that row and leaves the
extension's own overlay showing the saved value).

Only ids (course, assignment, student) pass between your tabs, through the extension's own
background worker; nothing is stored. Turn it off with *Keep the gradebook and SpeedGrader up to
date with each other, without reloading* under Grading Input.

### Course switching

The course name in Canvas's breadcrumb grows a noticeably larger, pill-shaped **Switch course**
button. Click it for a filterable list of the courses you teach and jump straight to another
gradebook. The list is cached for 30 minutes.

This isn't limited to the gradebook page - the same button is on every page inside a course
(the course Home page, Assignments, Modules, Discussions, a single student's Grades, wherever
Canvas draws that course's breadcrumb), so switching courses never means going back to the gradebook first.

### Reading and marking up a student's file (DocViewer)

When a student hands in a PDF or other document, SpeedGrader shows it in Canvas's DocViewer.
Gradebook+ adds to it (turn it off with *Easier controls when you read and mark up a student's
file* in Settings):

- **Fit page** and **Fit width** buttons beside DocViewer's own zoom buttons. Fit page shows a
  whole page, however large the PDF's pages are; Fit width fills the width. The choice is kept for
  the next student's file until you click it again to turn it off or use DocViewer's own + / −.
  It works by zooming the frame DocViewer is shown in (as zooming the browser out does), so marks
  and comment pins still land where you click.
- **A bigger comment box** for point comments, and **Ctrl+Enter** (⌘+Enter on a Mac) saves it.
- **C** picks the comment (point) tool, so a comment is C, click, type, Ctrl+Enter.
- **Deleting an annotation:** with its pop-up open, **Delete** presses DocViewer's own Delete and
  leaves DocViewer's "are you sure?" for you to answer (Backspace never deletes). The red trash
  button on an open pop-up, or beside a pin you point at, deletes in one click. The one beside a
  pin opens that pin first and deletes only its pop-up, never another one that was already open.

DocViewer's buttons are found by their labels; when one can't be found, that part simply
doesn't appear and DocViewer is left as Canvas made it.

### SpeedGrader draft protection

Unsent comment text in SpeedGrader is autosaved locally, keyed by host + course + assignment +
student, and restored if you come back to that submission with an empty box. The draft is
cleared only once Canvas confirms the comment posted; if Canvas fails, the text stays and you
are told so.

### Due dates in the header, and a link back to the assignment

Each assignment header shows a small line under the points ("Due Sep 12, 11:59 PM"),
read straight from Canvas's own assignment data. Turn it off in the options page if you'd
rather keep the header to two lines.

The assignment's title itself is a real link to that assignment's own page, so re-reading or
editing it is a click away instead of a trip through Canvas's assignments list. It opens in a
new tab — cmd-click, middle-click and "copy link address" all behave the way you'd expect —
and clicking it never triggers the header's own sort/drag handling underneath.

### Comment snippets

Type `/evidence` then `Tab` in SpeedGrader or in the comment popover to expand a saved snippet.
Edit the snippet list in the options page (first line = trigger, following lines = text).

### Class schedule (Assign To date and time boxes)

Connect the calendar that holds your classes — a Google Calendar works best — and every Due /
Available from / Until date or time box in Canvas's Assign To card shows that day's schedule beside
it: your classes in time order (e.g. *AP Biology P1 · 8:55 – 9:50 AM · Room 204*), with any all-day
events such as *A Day* above them. **Click a class and its start time goes into the time box**; the
small **End** button beside it puts in the end time instead (which one a click uses is a setting).
The panel follows the date box — pick a date in Canvas's own calendar and the panel shows that day —
and the arrows step to another day: pick a class there and that day goes into the date box too, so
choosing "next Tuesday, start of 3rd period" is one click. Classes named like the Canvas course being
edited are marked **This course** (numbers tell sections apart, so *Chemistry 3* is not *Chemistry 2*).
The same Assign To card on quizzes, discussions and modules is covered, and so are the time boxes in
**Also post to your other classes**, where each class is matched against its own course name.

To set it up, open the **Class Schedule** tab of the options page (the Class schedule tutorial links there, and so
does the class-time panel in Canvas while no calendar is connected) and click **Find my calendar
link**. Chrome asks once to let the extension read `calendar.google.com` and `api.veracross.com`
(where the school's class calendars come from); Gradebook+ then opens Google Calendar's settings in a
new tab, clicks your **All Classes** calendar under *Settings for other calendars*, scrolls to its
link and highlights it, reads it, and connects it. It comes back to the options page, closes the
Google tab and shows your next class. The school's own subscription link (`webcal://…`, in the
calendar's **URL** box) is used first; if that can't be read, the calendar's public iCal address is
tried. If your school account isn't the first Google account in Chrome, the next ones are searched
too. When nothing is found it says why (not signed in; no calendar called *All Classes*, with the
calendars it did see) and leaves the paste box as it was. The calendar's name is set in
`CALENDAR_NAMES` at the top of `src/options/calendar-finder.js`.

Or paste a link under **Or paste a calendar link yourself** and click **Connect calendar**. That one click checks the link, asks Chrome once to let the
extension read that calendar's site (only to fetch this calendar), reads the calendar and saves the
link; anything else you were editing on the page stays unsaved. It says *Connected* only when all of
that worked, with the calendar's name, your next class meeting (day, time and time zone), and where to
use it in Canvas. A calendar with no upcoming timed meetings is connected and says so.

**Where do I find my link?** has **Show me my link in Google Calendar**, which opens your *All
Classes* settings with the link highlighted and selected, ready to copy, and the steps by hand:
**Settings** → *Settings for other calendars* → **All Classes** → copy the **URL** box. For a
calendar of your own, select it → **Integrate calendar**, then copy its **Secret address in iCal
format** (private: it works without the calendar being public; keep it to yourself), or the *Public
address in iCal format* / *Public URL* of a calendar that is already public. A subscription link your
school gives you (`webcal://` or `.ics`), a share link, a bare calendar ID, or any other `.ics` feed
(Outlook, Apple, a school's scheduling system — Chrome asks for that site instead) works
too. Repeating events (weekly, daily, monthly), skipped, moved and cancelled meetings, and daylight-
saving changes are all handled; times are shown in your Canvas profile's time zone, which is what
Canvas's boxes mean. The calendar is read again every six hours, or with **Refresh** in the panel.

This replaces the old period *time shortcuts* (typing `1`–`4` in a time box); a period number left
in a class's saved due time from before is simply ignored.

### Make groups (People page)

A **Make groups** button sits beside Canvas's own **+ Group Set** on the People and Groups pages (only
where Canvas shows that button, so only to people who may make groups). It makes a whole group set in
one step:

- **How many:** a number of groups, or a number of students per group (*26 students → 7 groups of 3–4*).
  In a course with more than one section, the groups can be for one section's students only.
- **Group names:** a name format. Built in: *Group 1…*, *Team A…*, *Table 1…*, *Lab Group 01…*, the set's
  name plus a number, chemical elements and colors. Your own format uses `{n}` (1, 2, 3), `{nn}` (01, 02),
  `{A}` (A, B, C), `{a}` (a, b, c) and `{set}` (the set's name), or is a list of names separated by commas.
  A list shorter than the number of groups starts again with a number (*Red 2*). **Save format** keeps
  it in your formats (up to 12, synced like every other setting), and a preview shows the names first.
- **Putting students in groups:** sorted at random now (groups within one student of each other),
  placed by you, or students sign up themselves in Canvas (with an optional limit per group, and
  optionally only with classmates in their own section).

Nothing changes in Canvas until **Make N groups** is pressed. With random or hand-placed groups, the
set then opens as a board: one card per group plus *Not in a group*. Drag a student to another card,
or pick a group from the list beside their name. **Sort the rest at random** places only the students
who are not in a group yet; **Shuffle everyone** places them all again (just one section's students,
when a section is picked). Moves are shown highlighted and saved together with **Save N changes**, so
a shuffle you don't like is never sent. **Your group sets** lists the course's sets, each with
**Arrange students**, **Copy to…** and **Open in Canvas**.

**Copy to…** makes the same set (name, group names in order, group sizes, sign-up settings) in your
linked classes (see *Copy to other classes*), any other course you teach (this term's, or every term),
or another section of this course (named after the section). It can sort each class's own students into
the new groups at random. A class that already has a set with that name is left alone and the
result says so. Students from this class are never copied. Every write is Canvas's own Groups API
(group sets, groups, memberships); Canvas's own tabs show the new groups after a reload.

### Copy to other classes

For a course you teach to several classes (periods, blocks) that are **separate Canvas courses**
(not cross-listed): build an assignment, quiz, discussion, announcement, page or module once, then
put it in your other classes, each with its own dates. Below, each of those classes is called a
*section*, as in the code; the buttons say *class*, so it is never mistaken for Canvas's own sections.

**The whole workflow: tick a class, check its due date, press Copy.** The window is titled with what
is being copied (*Copy from Block 6 · Lab 4*) and has one card per class:

- Each card says in one or two words what that class has now: **Not there yet**, **Same**,
  **Different: points, instructions** (what differs, when it is known), **Deleted there** or **Has its
  own “Lab 4”** (a same-titled item that was not copied from here).
- No class starts ticked. Ticking one shows its **Due** date (that class's own date when it already has
  the item, else this class's). *More dates and a note* folds away *Available from*, *Until* and an
  optional note for that class only.
- Only a class whose version is **different** asks a question, and it is a picture, not a paragraph:
  *Which version should both classes have?* with **both versions as two cards side by side**, named
  (*Block 8 · this class* | *Block 6*). Words that differ are highlighted; a difference that changes
  grades is spelled out in bold above the cards (*Points: none in Block 8, 6 in Block 6*) and on each
  card. The newer one, when that is known, is tagged *newer* and starts picked; otherwise this class's
  does. Click **Use this one** on either card. Picking Block 6's version gives it to **both** classes:
  Block 6 keeps it (only its dates change) and this class is updated to it first, so anything copied out
  afterwards carries it (button: *Use Block 6's version in both*). *Show the full text* opens the cards
  in place. *Dates and student work stay as they are* sits right under them.
- The button says exactly what happens (*Copy to Block 6*, *Update dates in Block 6*, *Copy to 3 classes*)
  and the line beside it says it in words (*Adds it to Block 6.*, *Replaces Block 6's version.*,
  *1 new · 1 replaced · 1 brought here.*). **Cancel** sits beside it.
- When it is done: *✓ Done. Block 6 and Block 4 are up to date.*, then each class with the due date it
  got (*copied, due Nov 13, 11:59 PM*), **Open**, and **Undo** wherever the change was written in place.
- **Options** (folded): publishing (*Same as this class*, *Leave copies unpublished*, *Publish copies*),
  *Put new copies in the same module*, *Add more items…*, *Change your classes…* and *Compare all items…*.

Several items at once (from the course home or the Modules page, which open the item picker): each class
card lists the items with their own ticks and statuses; ticking the class ticks them all, except an item
that class already has its own of. *Move all of Block 6's dates* shifts that class by a number of days
and/or gives it one due time (`1:45 pm`).

**It works in both directions.** Which class an item was first copied from never matters to the teacher:
if this class's item was itself copied from Block 6, Block 6 still shows as *Already there*, and copying
updates Block 6's item in place (its title, instructions and, for an assignment, points, grading,
submission type and attempts), with that class's dates. It is never copied back as a second one. A
backup of what Block 6 had is kept on this computer for Undo.

**Where the button is.** It sits beside what it copies:

- On an assignment, quiz, discussion, announcement or page: a copy icon next to Canvas's **Edit**
  (hover for *Copy to other classes*). It copies that item. (Not on edit pages: what is copied is the
  saved version.)
- On the course home: **Copy to other classes** in the sidebar, under *Import Existing Content*. It opens
  the item picker. **Compare classes** sits right under it.
- On the Modules page: beside **+ Module**. It opens the item picker. **Compare classes** sits next to it.

**External links in modules.** A module's *External URL* items can be copied on their own: the **Links** tab
of the item picker, or the copy icon at the start of each external link's controls on the Modules page.
Each link is added to the matching module in each class, right after the item it follows here, with the
same title, address, *open in a new tab* setting, indent and published state. A class that already has a
link to the same address is left out, so pressing it twice never adds a second copy.

**The notice on an item's page.** When another class's version of the item on screen is not the same, one
short line per class says so, with one button:

| Line | Button |
| --- | --- |
| **Block 6** has a different version. | **Pick a version…** |
| Not in **Block 6** yet. (a new item, made in the last three hours) | **Copy to Block 6…** |
| You replaced this with **Block 6**'s version on Nov 12. | **Undo** |

Each button opens **Which version should both classes have?**: the two versions as two big cards, with
the words that differ highlighted, settings that differ at the top and a *newer* tag when that is known.
Click **Use this one** on a card (the newer one, when known, starts picked), then the one button
below it, which says what it will do (**Update Block 6** or **Update this class**). Each class keeps its
own dates, note, publishing and student work. Afterwards: **Undo** (when the class written to was the
one the other was copied from), **Open in Block 6**, and **Copy to your other classes too…**.

The notice can be hidden (×) until something changes again, or turned off under *Show a notice on an
item's page…*. A new item is not counted as missing in a class that already has an item of that kind with
the same title, nor in a class whose section is cross-listed into this course.

**Copy it while you make it.** On Canvas's own page for creating or editing an assignment, quiz,
discussion or page in a course you have linked, a panel sits just above **Save**: *Also copy to your
linked courses*. (A *linked course* is a separate Canvas course for another class period; *sections* are
only the sections inside one course.) Each linked course has a row that answers three questions before
you save: which class, what happens to it there (*Gets a new copy*, *Has it already: updated to this
version*, or *Edited there: keeps its own version, only its dates change*), and its due date:

- *same as this class* - the boxes are blank;
- *keeps Mon, Mar 9 at 8:00 AM* - the date that class already has, unchanged;
- *set to …* - a date or time you typed (time only, like `1:45 pm`: this class's day at that time, or
  click the time box and pick that class's period);
- *couldn't read its date there* - Canvas did not say what that class's date is, so it is left exactly
  as it is unless you type one. A copy that would replace it is not made; the banner offers **Try again**.

Tick the classes you want (each one's tick and usual due time are remembered), then press Canvas's own
**Save**. When the saved item opens, it is copied to every ticked class. The banner's headline is counted
from the same rows it shows, for example *Copied to 1 of 2 classes · 1 still copying* above *Block 6 ·
Copied* and *Block 8 · Still copying*. "Published" is never said for a copy: only Canvas's own record of
what students can see says that.

- **Only that editor's Save copies.** Pressing Save hands that editor's choices to the next page this tab
  opens, once. An editor that was never saved, a Cancel, another tab saving the same item, or another
  editor with the same title copies nothing.
- **A copy whose due date failed** shows *Copied · due date not set* with **Retry due date**, which sets
  only the date on the copy that exists: nothing is copied again.
- **A reload while Canvas is copying** brings the banner back and finishes that copy job (its dates
  included) instead of starting a second copy. A class whose copy had not started yet offers **Try
  again**; one whose request may have reached Canvas says to check that class first.
- **A copy job a closed tab left unfinished** is finished on the next Canvas course page if it is under
  half an hour old. An older one is not finished on its own, since you may have changed the copy by
  hand since: a notice offers **Finish now** (again at most every six hours), and the job is dropped
  after three days. When several tabs open at once, only one finishes a job.
- **Saving an edit of an item that is already in your linked courses updates their versions.** A class
  whose version was edited there says so on its row, with **Pick a version…** beside it.
- **A New Quiz** is copied with Copy to other classes once its questions are in.
- **Canvas's Add Module dialog** gets the same checklist.

### Compare classes: keep every class in step

One screen for *what in this class isn't the same in my other classes?* Open it with **Compare classes**
on the course home or the Modules page, from the copy window's *Options*, or from the notice.

Every assignment, quiz, discussion, page and module in this class gets a row, and each linked class a
column. Counts across the top (*3 not there · 4 different · 40 same*), and each cell says one of:

| Cell | Meaning | What you can do |
| --- | --- | --- |
| ✓ **Same** | Same instructions and settings. | Nothing to do. |
| + **Not there** / **Deleted there** | Never copied there, or deleted there. | Tick it. |
| ≠ **Different** | Not the same; *newer here* or *newer there* beside it when that is known. | **Pick a version…**, or tick it to send this class's version. |
| ! **Has its own** | That class has a same-titled item not copied from here. | Nothing: copying would add a second one. |

What differs in the settings is spelled out under the cell (*Points: none here, 6 there*), a module's cell
lists the items missing from that class's copy, and *unpublished there* / *published there* marks
publishing that differs. **Pick a version…** opens the two-card view above.

- **Show** *Only what's not the same* (the default) or *Everything*; filter by kind and by title.
- **Select all not there / all newer here** ticks those cells in one click (never one newer there). **Copy n
  ticked…** opens the ordinary copy window with exactly those (item, class) pairs ticked, set to replace,
  so you see each class's dates before anything is written. Nothing is copied from the board itself.
- **Match publishing (n)** publishes or unpublishes the copies so each matches this class, after a
  confirmation. Canvas keeps work students have already submitted published.
- **Items in your other classes but no longer here** are listed under the table, each with a link.
  Gradebook+ never deletes anything in your other classes.
- The board reads each class with a handful of Canvas list requests, never one request per item, so a
  course of a couple of hundred items is checked in seconds. **Check again** re-reads.

Announcements are not listed (they are one-off posts). A graded discussion's points are compared in the
copy window, not on the board. A module's items in a different order there are not counted as different.

### Copying: the details

**Choose your classes once.** The first time, it asks which of your classes are the same course as
this one. It pre-ticks courses with the
same name in the same term once "Period 2", "(P4)", "Section 7", "Block 3" and the like are set aside.
"Algebra 1" and "Algebra 2" stay different courses. Linked courses can copy to each other from
any of them. Only course ids (and their names, for the options page) are saved, in your Chrome
settings, so the links follow you to other computers.

**Dates for each section.** A section that doesn't have the item yet starts with this section's
dates; one that already has a copy starts with the dates that copy has there now, so updating a
copy never quietly resets that section's own dates. Dates are in your Canvas time zone (your
profile's), exactly as Canvas shows them. Edit any box, or, copying several items, move a whole
class at once (*Move all of Block 6's dates*): **Shift** it a number of days from this class's dates
and/or set its **Due time** (`1:45 pm`, `13:45`). A due time
of 11:59:59 PM keeps its seconds. Due, Available from
and Until are set for assignments, quizzes and graded discussions; Available from/Until for
ungraded discussions and pages (when Canvas allows dates on pages); Post at/Until for
announcements; Unlock at for modules. A copied module's assignments, quizzes and discussions each
get their own row. Dates are checked before anything is copied (available from ≤ due ≤ until).

**A note for one section.** Rarely, one section needs something the others don't ("Period 4: we
start this in class Thursday"). Open *More dates and a note* under that class. The note is
shown at the top of that section's instructions in a highlighted box, and only there. Updating
the copy later keeps it. A note written into the section you copy *from* is never carried to the
others. For anything more than a note, edit that class's copy in Canvas directly; it then shows as
*edited there* and won't be replaced unless you choose *Replace with this version*.

**Where the copy goes.** With *Put new copies in the same module* on (the default), a first
copy goes into that section's copy of the same module (or the one module there with the same
name), at the same position. A first copy also goes into the assignment group with the same name,
rather than Canvas's "Imported Assignments". Copies follow this section's published state, or you
can leave them unpublished or publish them (a module's items follow the module, as on the Modules
page). A copy you chose to keep as that section's own keeps its publishing too, unless you pick
one of those two. Announcements post at each section's own *Post at* date.

**How it is done, and why it is reliable.**

- The copy is **Canvas's own selective course copy**, the request Canvas's "Copy To…" sends. That
  copy brings rubrics, files linked from the instructions, quiz questions (New Quizzes included)
  and a module's contents along, and rewrites links to point inside each section.
- The copy is found afterwards through Canvas's own record of what it copied where
  (`asset_id_mapping`), never by guessing from a title.
- Dates are written through the same `date_details` call Canvas's Assign To tray uses. Overrides
  already in a section (a student's extension, say) are left exactly as they are. Then the dates
  are read back to confirm Canvas kept them.
- An item that is assigned only to particular students or sections there is not given base dates.
  That would assign it to everyone. Neither is a discussion with checkpoint due dates. Both are
  reported.
- A section Canvas refuses something for gets that reason shown against that section. Typical
  reasons are a closed grading period, a Blueprint lock, a role without rights, or unpublishing
  work students have submitted. The other sections carry on.
- A New Quiz is only dated and published once Canvas has finished importing its questions.
- An item that is open only to particular sections in that course (an older section-specific
  discussion) is not given dates either, since that would open it to everyone.
- **Many items, one Canvas copy per class.** Items that need no particular placement in a class (every
  update of an existing copy, and first copies with no module to go into) travel together in one selective
  course copy, so updating twenty items in three classes is three Canvas jobs, not sixty. A first copy that
  goes into a module gets a copy of its own (Canvas places a whole copy in one module); first copies headed
  for the same assignment group share one. Each item is still found through Canvas's record and dated,
  noted and published on its own, and one that Canvas refuses is reported against that item only.
- Canvas runs copies into one course one after another. You can close the dialog while it works:
  copying carries on as long as the page stays open, and a message says when it is done. Each copy
  is saved on this computer as soon as Canvas accepts it. If the tab closes before Canvas finishes, the dates, note and
  publishing are applied the next time you open any page of that Canvas, and you are told. Each item of a
  shared copy is crossed off as soon as it is done, so only what is left is finished later.
- Nothing is copied until you press Copy.

**The record of what was copied.** Which class changed an item is known from a fingerprint of each copy's
text and settings, taken when it is copied. It is kept in your own Canvas account's user data (Canvas's
custom data; private to your account, though Canvas admins with the right permissions can see user data)
and on this computer, so a copy made on one computer is recognised on every other. Without a record (an
item copied by hand, say), two versions that differ are just **Different**. A title-only change is not
noticed. Writing one class's version onto the item another was copied from translates its links to that
class's own files, pages and items, copies a file only the other class has, keeps that class's own note,
checks just before writing that it has not changed since the view opened (another tab, a co-teacher), and
keeps a backup of the last five versions for thirty days for **Undo**. Quiz questions, rubrics and module
contents are not written that way; copying from the class the item came from replaces them.

Limits worth knowing:

- Each section's copy gets base ("everyone") dates. Section-specific dates *inside* one course
  (Canvas sections within a single course) are Canvas's own Assign To.
- Copying one item does not copy other items it links to. Copy those too, or Canvas leaves the
  link pointing nowhere and lists it as an issue, which is shown in the results.
- An item copied on its own into a module, and later copied again as part of the whole module, can
  appear twice in that module. Canvas treats the two placements as different.
- Pages' scheduled publishing (*Publish at*) is not set per section.

---

## Settings

Everything is in the options page — click the toolbar icon, or `chrome://extensions` →
Gradebook+ → Details → Extension options. It opens to a sidebar of tabs (Layout &
Display, Cell Indicators, Grading Input, Comment Snippets, Class Schedule, Course & Domains, Sync &
Backup, Diagnostics); Save and Restore defaults stay visible in the sidebar no matter which
tab you're on. Every feature above can be switched off individually. Nothing is configurable
from inside the gradebook, by design.

### The same settings on every computer

Settings and snippets travel two ways, and either one is enough:

1. **Your Google account (Chrome sync).** Everything is saved to `chrome.storage.sync`, which Chrome
   carries to every computer where Chrome is signed in to **the same Google account with sync turned
   on**, including **Extensions** (Chrome → Settings → You and Google → Sync and Google services →
   Manage what you sync). A change shows up on the others within a minute or so.
2. **Your Canvas account.** With *Also keep my settings in my Canvas account* on (the default, under
   Sync & Backup), every Canvas course page also keeps the settings in step with a copy in your own
   Canvas user data (Canvas's per-user `custom_data`: private to your account, though Canvas admins with the right permissions can see user data). Any computer
   where you open Canvas picks them up within about a minute, even when Chrome sync is off, is
   signed in to a different Google account, or has been turned off by your school, which many
   schools do for their accounts.

**What travels, and what stays on one computer.** Every setting on every tab of the options page,
and every snippet, travels both ways. So do the classes you link for *Copy to other classes* and, in
*Also post to your other classes*, which classes you tick in each course and each one's usual due
time (these go by Chrome sync only). Three things stay on the computer where they happen, by design:

- **Class Schedule's calendar permission.** Your calendar's address travels with Chrome sync, but
  Chrome asks for permission to read `calendar.google.com` separately on each computer. On a new
  computer the schedule panel in Canvas says so and offers **Allow calendar access on this computer**,
  which opens Class Schedule with that button ready to click — once per computer, without pasting the
  link again. (The address is not kept in
  the Canvas copy, since a Google "secret address" lets whoever has it read that calendar: with Chrome
  sync off, paste it on each computer.)
- **SpeedGrader comment drafts** — unsent drafts stay with the computer you typed them on.
- **Self-hosted Canvas domains** (Course & Domains) — Chrome asks for each site's permission on
  each computer. Schools on `*.instructure.com` never need this.

The two are merged one setting and one snippet at a time, and for each the newer change wins. So a
snippet added on one computer and a setting changed on another both survive, and a snippet deleted
on one computer stays deleted.

- **Each change's time travels with it.** It is stored next to the setting in Chrome sync and in the
  Canvas copy, so a change that arrives late by one route never beats a newer one that came by the
  other.
- **Times are on Canvas's clock.** Once a computer has opened Canvas, its changes are timed on Canvas's
  clock, so a computer whose own clock is wrong can't win with an old change.
- **A new computer doesn't overwrite your settings.** Built-in defaults written out by a new install
  count as no change at all, so they never undo a snippet you deleted or edited elsewhere.
- **Older versions are handled.** Settings stored by an older version of the extension are moved over
  first, so nothing in them is lost.
- **When it can't tell which change is newer, it asks you.** This happens when two computers that
  never synced have different values and neither has a recorded time. Sync & Backup lists those, and
  you choose *Keep this computer's* or *Use the other computer's*. Nothing is guessed.
- **It only ever pairs with you.** The Canvas copy belongs to the first Canvas account this Chrome
  profile merged with. If someone else signs in to Canvas on your Chrome (a co-teacher, a student at
  your desk), nothing is merged either way, and Sync & Backup says so.
- **Nothing is lost to the 100-snippet limit.** If merging two computers' snippets would go over the
  limit Chrome allows, the extras stay in your Canvas copy and are listed there, rather than being
  dropped.

**Is it working?** Options → **Sync & Backup** → *Your other computers* says whether Chrome sync is
reaching your other computers (each computer checks in through it every few hours, and lists them
with when each was last seen). It also says when the Canvas copy was last in step, and how many
changes went each way. If no other computer shows up through Chrome sync, the panel says what to
check. The Canvas copy keeps working regardless.

- Each setting and each snippet is saved as its own entry, so you can keep up to 100 snippets of
  up to 2,000 characters.
- **Save** writes only what you changed on that page, so saving on a computer that hadn't caught up
  yet doesn't put its old settings back everywhere.
- The Copy Roster layout (names, sort, columns, header, the tab last used) is a setting too, and travels the same way.
- A copy loaded with **Load unpacked** is a different extension as far as Chrome is concerned, with
  its own Chrome-sync settings; the Canvas copy is shared between it and the store version.
- **Export** / **Import** under Sync & Backup still carry settings by hand.

## Diagnostics

Turn on **Keep a diagnostics log** in the options page, open a gradebook, then come back and press
**Refresh**. You get course id, student and assignment counts, submissions loaded, instructor
comments found, mapped and unmapped cells, failed requests, and a recent event log.

For a slow gradebook, the `load.*` facts give the milliseconds from the page starting to load to
each step: `courseReadStarted`, `assignmentsKnown`, `rosterKnown`, `gridReady`, `modelReady`,
`firstColumnsLoaded`, `visibleColumnsLoaded` and `firstPaintWithGrades`. The largest gap between
two neighbours is where the time went.

The **Updates** section shows the installed version (and the one it updated from), when Chrome
last checked the Web Store, when it will allow the next check, and **Check for updates now**.

Student names, grades and comment text are never written to the log — only counts and ids.

## Privacy

- All requests go to your own Canvas host, using your existing session cookie and Canvas's own
  CSRF token, exactly as the Canvas web app does.
- No API token, no login, no account.
- No analytics, no telemetry, and no other external servers — not even web fonts; the
  extension uses your system fonts. The only network permission is your Canvas domain — plus, only
  if you connect a class-schedule calendar, that calendar's site (e.g. `calendar.google.com`), which
  is used for nothing but fetching that one calendar.
- One exception, for Hidden Gems (the weather and seasons on Canvas): while it is on, the extension
  asks Open-Meteo (`api.open-meteo.com`, a free weather service) whether it is snowing at two fixed
  points, Malvern and Center City Philadelphia, at most once every 20 minutes, and not again on a day
  it has already snowed on your Canvas page. Nothing about you, your
  classes or Canvas is in the request; like any web request, it comes from your computer's IP
  address. Turn off Hidden Gems in the options to stop it.
- The class-schedule calendar's address is kept in Chrome sync only — never in the Canvas copy of
  your settings, since a Google "secret address" lets whoever has it read that calendar. The classes
  read from it (titles, times, rooms) stay on this computer (`chrome.storage.local`).
- Settings sync through your Chrome profile (`chrome.storage.sync`) and, unless turned off, a copy in
  your own Canvas account's private user data (see "The same settings on every computer" above). That
  copy holds settings and snippets only. Each computer's check-in through Chrome sync holds a random id,
  the kind of computer (Mac, Windows, Chromebook) and a time. SpeedGrader drafts and the
  diagnostics snapshot stay on the device (`chrome.storage.local`).
- Student data is never persisted. The cross-course student search and Copy Roster hold their
  rosters in memory for the life of the page (or the open panel) and no longer; the only thing cached on disk from Canvas is your own
  list of course names and terms, for 30 minutes.
- Copy to sections keeps a fingerprint of the text of each copy it made, and a short summary of its
  settings (points, attempts and the like), so it can tell later whether that copy was changed. Fingerprints are stored in `chrome.storage.local` and in your own Canvas account's
  user data (Canvas's custom data API; private to your account, though Canvas admins with the right permissions can see user data), with course and item ids. It also keeps on
  this computer, until it is done, each copy Canvas is still working on: course and item ids, the dates
  and the section note. When a copy's changes are brought back to the original, the original's previous
  title and instructions are kept on this computer for Undo. No student data.
- Keeping tabs in step passes only ids (course, assignment, student) between your own Canvas tabs,
  through the extension's background worker, and stores nothing. What is handed to Canvas's own
  page is the grading fields of a submission Canvas itself just returned — never comments, names or
  submission content.

---

## How it is put together

```
manifest.json                     MV3 manifest; the page's content scripts in three ordered entries
src/background.js                 service worker: defaults, options, message routing
src/dynamic-scripts.js            service worker: content scripts for self-hosted Canvas domains
src/settings-times.js             service worker: this computer's Chrome sync check-in
src/calendar-sync.js              service worker: fetches the class-schedule calendar, keeps its classes
src/script-manifest.js            the ordered file lists (mirror of the manifest entries): every
                                  course page / the gradebook and SpeedGrader only / the boot
src/studio-roster.js              service worker: passes Studio's class-list request to the Canvas page,
                                  and confirms a Studio frame's top page is Canvas
src/frame-gate.js                 the one script frames get; adds snippets to comment-editor frames
src/self-update.js                service worker: update checks, Reload notice on tabs already open

src/core/                         pure logic - no DOM, no chrome.* at load time
  util.js                         settings, defaults, sanitizing, diagnostics, small helpers
  canvas-api.js                   same-origin Canvas REST client (CSRF, pagination, retry, pooling)
  settings-mirror.js              settings merged with the copy in the teacher's Canvas account
  grade-ops.js                    token -> Canvas form params + optimistic patch (M / E / L / 0 ...)
  post-ops.js                     which grades are still hidden from their students
  clipboard-matrix.js             TSV / column / spaced-column clipboard parsing
  comment-analysis.js             "did I author this comment" logic and thread analysis
  grid-map.js                     cell <-> (student_id, assignment_id) mapping maths
  totals.js                       letter-grade scale, Total rounding and icon thresholds
  roster-format.js                roster -> email list / TSV / HTML table / CSV
  snippets.js                     /trigger + Tab expansion
  course-calendar.js              iCal parsing, repeats, time zones, one day's classes, course matching
  model.js                        assignments, students, submissions, caches, events
  ui.js                           the one transient toast

src/gradebook/
  dom-adapter.js                  THE ONLY file that knows Canvas's grid markup
  cell-registry.js                element <-> cell identity, paint signatures
  indicators.js                   bubbles, counts, late/missing/excused status, value overrides
  canvas-store.js                 hands saved submissions to Canvas's own in-page store
  live-sync.js                    tells other tabs of the course what changed; follows them
  writer.js                       optimistic writes with rollback, dedupe, error reporting
  selection.js                    multi-cell selection
  cell-actions.js                 double-click -> Canvas's own tray arrow; two-pane row hover
  keyboard.js                     M / E / L, navigation, editor reconciliation
  bulk-paste.js                   validate-then-write clipboard application
  frozen-total.js                 keeps Canvas's own Total column beside the names
  layout.js                       compaction, column widths, header decoration
  post-grades.js                  the per-column Post button and the posting job
  comment-popover.js              in-place comment thread and reply
  roster-export.js                Copy Roster in the Student Name column's menu
  course-switcher.js              breadcrumb course dropdown + shared teaching-course list
  student-search.js               cross-course student search (rosters in memory only)
  content.js                      bootstrap (full gradebook, or just the course switcher
                                   elsewhere in the course), single rAF paint pass, observers

src/assignments/course-schedule.js class-schedule panel beside Assign To date/time boxes
src/core/section-sync.js          Copy to sections: requests, dates, notes, change tracking (pure)
src/sections/sync-runner.js       Copy to sections: survey each section, copy, apply dates/note,
                                   find copies both ways, bring a copy's changes back
src/sections/sync-dialog.js       Copy to sections: page button, dialog, page notice, review
src/sections/sync-board.js        Compare classes: every item against every linked class, bulk fixes
src/sections/inline-copy.js       the panel in Canvas's own editors; the copies after its Save
src/sections/link-copy.js         Copy a module's external links to the other classes (Modules API)
src/core/group-builder.js         Make groups: name formats, group counts, random sorting, copies (pure)
src/groups/group-builder.js       Make groups: People page button, dialog, board, copy to classes
src/speedgrader/content.js        comment draft autosave; live sync with the gradebook
src/speedgrader/sidebar-layout.js the sidebar as Submission / Assessment / Comments cards
src/speedgrader/doc-zoom.js       zooms DocViewer's frame for Fit page / Fit width (SpeedGrader page)
src/speedgrader/docviewer-tools.js Fit buttons, bigger comment box, shortcuts (inside DocViewer)
src/page/env-bridge.js            page context: ENV ids, column widths, Canvas's store and tray
src/page/write-watch.js           page context: reports Canvas's own submission writes (ids only)
src/live-relay.js                 service worker: relays change announcements between course tabs
src/options/                      the only settings UI
src/styles/                       all CSS, scoped under html.cgp-*
tests/                            node:vm test harness + suites
```

Design rules the code sticks to:

- **Writes go through Canvas's REST API**, not through simulated clicks. Before any API write,
  any open Canvas cell editor is cancelled so it cannot commit a stale value afterwards. Canvas's
  answer then goes into Canvas's own in-page store, so there is one record, not two.
- **Canvas decides statuses.** Missing, Late and resubmitted are read from what Canvas computes,
  never inferred from a grade; entering a grade never adds a status.
- **The DOM is for display and identity only.** All grid-markup knowledge lives in
  `dom-adapter.js`; if Canvas ships a new gradebook, that is the file to update.
- **Nothing waits that does not have to.** The gradebook reads the course while Canvas is still
  drawing its grid, list pages Canvas numbers are read several at a time, and background warming
  queues behind the columns on screen. Frames inside a course page (rich-text editors, SpeedGrader's
  submission preview) get one small gate script instead of the whole content-script set.
- **One paint pass.** Every repaint is coalesced into a single `requestAnimationFrame`
  callback, mutations the extension itself makes are ignored by the observers, and paint
  signatures stop repeated work — so no render loops.
- **Optimistic, then truthful.** A cell updates instantly, then reconciles with what Canvas
  actually stored; a failed write rolls the cell back and says so once, briefly.

## Tests

```bash
node tests/run.js
```

595 cases covering the parts where being wrong would be expensive: `M` → Missing and `M`
again → not Missing, `L` → Late and `L` again → not Late, both leaving the grade untouched either
way, `E` → Excused, a grade never adding a status (and lifting an applied Missing only when asked),
statuses read exactly as Canvas computes them, the hand-off to Canvas's own store (and never
without `assignment_visible`), opening the tray on a grade still being typed, change
announcements between tabs, plain `0` is *not* Missing, letter-grade exceptions, clipboard
matrix parsing (TSV / column / spaced / ragged / CRLF), clipboard-to-cell mapping and its
refusals, instructor-comment authorship (including drafts, other teachers, numeric vs string
ids, student replies), comment cache updates after a save, bulk dedupe and last-write-wins,
Total formatting and row alignment, the status a cell must show the instant `M` or `L` is
pressed, which submissions count as still hidden from their students, settings clamping, and a
column-wide fetch that was already in flight when a write landed on one of its cells never being
allowed to overwrite that write once it lands.

Syntax-check everything with:

```bash
for f in $(find . -name '*.js'); do node --check "$f" || echo "FAIL $f"; done
```

## Troubleshooting: if something doesn't light up

Canvas's actual gradebook markup can vary between instances, and this extension was built and
unit tested without access to a live one. If comment bubbles don't appear, column widths don't
change, or a keyboard shortcut seems to do nothing:

1. Open the extension's options page and turn on **Keep a diagnostics log**.
2. Reload the gradebook, let it fully load, and try the thing that isn't working.
3. Come back to options → **Diagnostics** → **Refresh**.
4. Look at `columnsUnresolved` and `rowsUnresolved` under counters/facts. Zero means the
   extension found every column and student row; a non-zero number means some cells could not
   be identified, which is why indicators, widths, or shortcuts might not apply to them.
5. If anything is unresolved, `sampleUnresolvedHeader1/2/3` and `sampleUnresolvedRow1/2` show a
   structural sample (element id, class name, link hrefs - never student names or grades) of
   what the extension is actually looking at, which is the fastest way to fix the mismatch.

Two things that no longer happen, as of this fix:

- Pressing `M`/`E`/`L` in a grade cell used to occasionally fall through to Canvas's own
  editor and produce Canvas's "invalid grade" toast if the cell couldn't be identified yet.
  It now always intercepts the keystroke and shows its own message instead, so a stray letter
  is never left sitting in a grade cell.
- Column identification now also matches an unresolved header's visible title text against
  the assignment list from Canvas's API as a fallback, in addition to several more id/attribute
  patterns, since SlickGrid's generated header ids are not always in the exact shape a first
  pass assumed.

## Known limitations

- **Not verified against a live Canvas instance.** The pure logic is unit tested, but the
  DOM-dependent parts (grid mapping, column resizing, control collapsing) were written against
  Canvas's documented markup and could not be exercised against a real gradebook here. That is
  exactly what the diagnostics panel is for: if something looks off, turn it on, reload the
  gradebook, and read the unmapped-cell and failed-request counts.
- **Frozen Total relies on Canvas's own "Move to Front" / "Move to End".** The extension calls
  the same Canvas functions those menu items do. If a Canvas update ever renames them, the Total
  simply stays where Canvas put it (and the diagnostics panel reports `frozenTotal.notPlaced`).
- **Row height is unchanged.** SlickGrid computes row positions in JavaScript from its own row
  height; overriding it in CSS misaligns every row. Vertical space is won by collapsing Canvas's
  chrome instead.
- **Column resizing requires SlickGrid's supported API.** Gradebook+ waits for a stable, complete
  column model, changes every requested width in one `setColumns` transaction, and then asks the
  grid to invalidate, render, and resize its canvas. If Canvas does not expose that API, narrowing
  remains presentation-only; Gradebook+ never simulates resize-handle drags that could persist a
  partial set of widths as the teacher's preferences.
- **Grading periods.** Analyze Scores reads course totals with the same grading-period filter
  Canvas's own Total column is currently using, learned from the page itself rather than assumed,
  including when a grading period is the server's own default rather than something spelled out
  in the URL.
- **Anonymous or moderated assignments** are refused for API writes, since the identity mapping
  a write depends on is deliberately hidden there.
- **Posting grades uses Canvas's GraphQL endpoint** (`postAssignmentGrades`), which is what
  Canvas's own Gradebook uses. On a Canvas build without that mutation the extension falls back
  to the older "unmute this assignment" REST parameter, which posts the whole column rather
  than only its graded submissions; it says so in the toast when it does. That fallback is
  only used when Canvas positively reports the mutation missing (HTTP 404/501 or a schema
  error), never after a network failure — the post may already have gone through, and the
  column is re-checked instead. If both are refused, nothing is changed and the column's own
  menu still works. The Post button posts every section's graded submissions.
- **Keeping every view in step relies on Canvas's own page objects** — its Gradebook component
  (`updateSubmissionsFromExternal`, `openSubmissionTray`, `renderSubmissionTray`) and the platform
  SpeedGrader's `canvas.refetchSubmission` message — read from Canvas's open-source code but not
  exercised against a live instance here. Each step falls back to the previous behaviour when it
  cannot be reached: patching the grid's rows directly, clicking Canvas's own tray arrow, a reload
  notice in SpeedGrader. Diagnostics counts which path each hand-off took (`canvasStore.stored.*`).
- Changes made by **someone else** (another teacher, a student submitting) are picked up when you
  come back to the gradebook tab, not the instant they happen; only your own tabs announce changes.
- Chrome / Edge (Chromium 116+). Not tested in Firefox, which needs a different manifest.
