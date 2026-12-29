# Combined calendar boxes

Status: ready-for-agent. Delivery: PR 3 of 3. A mockup must be approved before any calendar code is written.

## Problem Statement

The calendar draws one box per channel. With four channels, two posts on one day become eight boxes, most hidden behind "Show more". The boxes show only a snippet of text, so I cannot tell which post is which.

## Solution

One box per post. Each box has a coloured bar, a 16:9 image, one or two lines of text, and a footer with an icon for each channel and the time. It applies to the day, week, month and list views.

## User Stories

1. As a social media manager, I want one box per post instead of one per channel, so that the calendar is not cluttered.
2. As a social media manager, I want an icon for every channel in the footer, wrapping onto a new line when they do not fit, so that I can always see where the post goes.
3. As a social media manager, I want a 16:9 image of the post in the box, so that I recognise it without opening it.
4. As a social media manager, I want a still frame for a video, so that video posts are recognisable too.
5. As a social media manager, I want one or two lines of text under the image, so that similar images can be told apart.
6. As a social media manager, I want the publish time in the footer, so that I can read the day's order.
7. As a social media manager, I want posts without media to skip the image area, so that they take less space.
8. As a social media manager, I want a post whose media is missing to look like one without media, so that I never see a broken image.
9. As a social media manager, I want posts created together for the same time to share a box, so that a box matches how I think of a post.
10. As a social media manager, I want a channel I moved to another time to get its own box, so that the calendar shows when things really go out.
11. As a social media manager, I want unrelated posts at the same time to stay separate, so that nothing is merged by accident.
12. As a social media manager, I want "Show more" to count posts, not channels, so that the number means something.
13. As a social media manager, I want a green border only when every channel has published, so that green means done.
14. As a social media manager, I want a red border when any channel failed, so that a partial failure stands out.
15. As a social media manager, I want a red "!" on the failed channel's icon with the error on hover, so that I know which one and why.
16. As a social media manager, I want to click a box to open the editor, so that editing works as it does now.
17. As a social media manager, I want to click a channel icon to open that channel's live post or statistics, so that I keep per-channel access.
18. As a social media manager, I want to drag a box and move every channel together, so that rescheduling is one action.
19. As a social media manager, I want to be asked first when some channels have already published, so that nothing is posted twice by accident.
20. As a social media manager, I want to be told which channels did not move if one fails, so that I am not left guessing.
21. As a social media manager, I want Delete to ask "all channels, or just one?", so that I can remove one channel.
22. As a social media manager, I want posts that can only be deleted as a whole to say so, so that the missing choice is explained.
23. As a social media manager, I want duplicate and preview to stay on the box, so that I do not lose tools.
24. As a social media manager, I want tags and their colour to stay in the top bar, so that my colour coding still works.
25. As a social media manager, I want recurring posts combined on each date they repeat, so that they match other posts.
26. As a social media manager, I want projected pipeline items combined in the same way, so that queued and scheduled posts look alike.
27. As a social media manager, I want selecting a box in the list view to select all its channels, so that bulk actions apply to the whole post.
28. As a social media manager on a phone, I want month cells to stay compact, so that the month still fits.
29. As a keyboard or screen-reader user, I want channel icons to be labelled buttons, so that I can use them without a mouse.
30. As a social media manager, I want the calendar to stay fast with many images, so that the new design does not slow me down.
31. As an API user, I want the public API response unchanged, so that my integrations keep working.

## Implementation Decisions

### Which posts share a box

- Posts share a box when they were created together and have the same publish time. "Created together" means the same creation batch or, without one, the same group. Pipeline channels share a group; other multi-channel posts share a batch.
- Matching text and time alone never merges posts.
- If a batch holds the same channel twice at one time, the repeat gets its own box, matching how the editor treats it.
- Older posts with no batch and separate groups stay as separate boxes. There is no backfill.
- Grouping is one pure function in the frontend. It takes the loaded posts and returns boxes, in stable order. All four views use it.
- The box shows the text and media of its first channel that has media, or of its first channel when none does. Channel order is stable across reloads.

### Data

- The calendar responses gain the batch and one thumbnail for the first attachment: its path, or its stored thumbnail when there is one. The full attachment list is not sent.
- The post query is shared with the public API and the agent's post list tool. The new fields are requested only by the calendar, so those two responses do not change. The projected pipeline and list responses gain the same fields.
- No schema change and no migration.

### Box

- Order: tag bar, 16:9 image cropped to fill, text, footer with channel icons and time.
- Images load lazily. A video without a stored thumbnail shows a still first frame and never plays. An image that fails to load is removed from the box.
- The footer wraps and never overflows sideways. Every channel icon is shown, and icons and time flow onto a new line when they do not fit, at any column width. There is no "+N" for channels.
- Phones keep a compact month cell. The mockup settles its exact look, including "+N" for extra posts.
- Design tokens and existing components are used; the deprecated custom colours are not.

### Outcome

- Any failed channel: red border, "!" on that icon, error on hover.
- All channels published: green border and tick.
- Anything else, including some published and some still waiting: no coloured border. Published channels show a small tick on their icon.
- Each channel's outcome comes from the existing outcome helper, so its rules do not change.

### Actions

- **Click** on the box opens the editor, which already loads the sibling channels.
- **Channel icon** opens a small menu with "Open post" and "Statistics", under the same conditions as today. A post whose release is missing offers "Connect post" there, as now.
- **Duplicate, preview, delete** stay in the top bar on hover. Preview uses the first channel. The superadmin debug copy stays too.
- **Drag** moves every channel in the box. It uses the existing date endpoint once per channel, or the existing pipeline item endpoint once for a queued pipeline item. If any channel has published, or was due in the past, the existing question is asked once for the whole box and names those channels. Failures are reported per channel and the calendar reloads.
- **Delete** offers all channels or one, as the editor does. Channels that share a group can only be deleted together, because deletion works on a group. That applies to every pipeline post, published ones included, not only queued ones.
- No provider-specific branches are added to the calendar.

### List view

- Grouping applies within a loaded page. A post whose channels fall across two pages shows as a box on each page.
- Selecting a box selects all its channels for the existing bulk actions.

## Testing Decisions

- Tests check which boxes come out for given posts, not markup or classes.
- **Seam: the grouping function**, next to the existing frontend specs for the calendar outcome and the year grid. Cover:
  - same batch and time combine; a moved channel separates
  - a pipeline group combines, queued and claimed
  - unrelated posts with the same time and text stay separate
  - no batch and separate groups stay separate; a repeated channel separates
  - recurring posts combine per date
  - combined outcome: all published, one failed, mixed
  - which text and image represent the box
- Frontend specs are not run by CI in this repo, so this one is run locally.
- **Backend:** check that the public API and agent post list responses do not gain fields.
- **Manual check on the local copy**, with before and after screenshots of all four views and a phone-width month. Exercise drag, delete, the channel menu, a partial failure and "Show more". Compare the public posts response before and after.

## Out of Scope

- The year view.
- Merging older posts that were never linked.
- Moving a single channel by drag. Its time can still be changed in the editor.
- A user setting to switch back to one box per channel.
- Deleting one channel of a pipeline post.
- Fixing queued projections that can show one slot early (candidate 2 of the December 2026 architecture review).

## Further Notes

- The mockup shows week and month boxes, a partial failure, a post without media, a video, many channels and the phone month cell. Its "+4" for extra channels is superseded: the footer wraps and shows every icon.
- Dragging a pipeline post in the day before its slot can already leave its card stuck in "publishing". This change does not fix or worsen that; Clean up can release such cards.
