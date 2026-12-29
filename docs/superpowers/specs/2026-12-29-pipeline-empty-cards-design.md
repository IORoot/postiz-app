# Empty pipeline cards

Status: ready-for-agent. Delivery: PR 1 of 3.

## Problem Statement

Some cards in the Published section of my pipelines are empty: no channel, no text, "No media". I cannot get rid of them, because Remove and Delete are disabled on published cards. They clutter the pipeline and look like real entries.

The cards are empty because their posts were deleted, not only their media. Deleting a post takes its pipeline card away only when the card is queued or failed, so a published card is left behind with nothing in it.

## Solution

- Delete works on published cards. It removes the card and leaves the post on the calendar.
- Deleting all the posts of a published card removes the card too, so no new empty cards appear.
- Settings > Clean up gets a "Remove empty cards" action that clears the ones that already exist.

Nothing is ever deleted from Facebook, Instagram or any other platform.

## User Stories

1. As a pipeline owner, I want to delete a published card, so that I can tidy my pipeline history.
2. As a pipeline owner, I want the post of a deleted published card to stay on the calendar, so that I keep a record of what went out.
3. As a pipeline owner, I want the confirmation to say that only the card is removed, so that I am not afraid of losing the post.
4. As a pipeline owner, I want the live posts on each platform to be untouched, so that tidying never affects my audience.
5. As a pipeline owner, I want Delete on a queued or failed card to work as it does today, so that nothing I rely on changes.
6. As a pipeline owner, I want to delete an empty card from its own menu, so that I can clear a single one on the spot.
7. As a pipeline owner, I want a published card to disappear when I delete its post from the calendar, so that no empty box is left behind.
8. As a pipeline owner, I want the same when the post is deleted through bulk delete, the public API or an agent, so that every route behaves the same.
9. As a pipeline owner, I want the same when I use "delete all posts" in Clean up, so that a clean-up does not create empty cards.
10. As a pipeline owner, I want a card that still has at least one post to stay, so that partial history is kept.
11. As a workspace admin, I want a "Remove empty cards" action in Clean up, so that I can clear all existing empty cards at once.
12. As a workspace admin, I want to see how many cards will be removed before I confirm, so that there are no surprises.
13. As a workspace admin, I want the action to say how many cards it removed, so that I know it worked.
14. As a workspace admin, I want the action to cover empty cards in every pipeline of my workspace, so that I do not repeat it per pipeline.
15. As a workspace admin, I want a card that is publishing right now to be left alone, so that a running slot is never disturbed.
16. As a workspace member without admin rights, I want Clean up to stay unavailable to me, so that permissions do not change.
17. As an installation owner, I want the action limited to the caller's workspace, so that other workspaces are never affected.
18. As an installation owner, I want no data migration, so that upgrading is safe.

## Implementation Decisions

- **Delete on a published card** detaches the posts from the queue item, then marks the item removed. The repository already has this operation for republishing; the pipeline service uses it when the item is published. Queued and failed items keep the current delete, which also soft-deletes their posts.
- **Detaching is required, not optional.** The existing "purge removed queue items" clean-up deletes every post still linked to a removed item. A card removed without detaching would lose its calendar post at the next purge.
- **Consequence of detaching:** a detached post no longer belongs to a pipeline, so the year view counts it in the neutral circle instead of the pipeline's colour.
- **The existing item action endpoint is kept.** No new endpoint and no change to its request. The server decides from the item's status.
- **Menu rules.** Delete is enabled for queued, failed and published cards. Remove ("keep as drafts") stays limited to queued and failed cards, because a published post should not become a draft.
- **Confirmation text** for a published card says the card is removed from the pipeline and the post stays on the calendar. An empty card uses the same text.
- **Automatic removal.** Deleting posts by group also removes a published queue item once it has no live posts left. The check runs after the posts are deleted. This lives in the shared delete path, so the calendar, bulk delete, public API and agents all get it. The "delete all posts" clean-up includes published items in the same way.
- **An empty card** is a queue item that is not already removed and has no live posts. The clean-up covers published, failed and queued items, plus publishing items claimed longer ago than the existing stuck threshold. Items still being created are never touched.
- **Clean-up action.** One new action in the existing clean-up enum, using the existing preview, confirm and run flow and the existing admin check. It marks the items removed; it does not delete rows. "Purge removed queue items" can delete them afterwards.
- **No schema change and no migration.**
- **Docker overlay.** Every changed file keeps a matching copy line.

## Testing Decisions

- Tests check behaviour: given a card in this state, this happens to the card and its posts.
- **Seam: the services with faked repositories**, as in the existing clean-up and pipeline service specs. Cover:
  - deleting a published item keeps its posts; deleting a queued or failed item still removes them
  - deleting a group's posts triggers removal of its published card
  - the clean-up preview and run agree on the count
- **Menu rules:** extend the existing pipeline utilities spec for which statuses allow Delete and Remove.
- The queries themselves (no live posts, workspace scope, stuck threshold) are not proven by faked repositories. They are checked by hand against the local database.
- **Manual check on the local copy:** publish or seed a published card, delete it and confirm the post stays on the calendar. Delete another published card's post from the calendar and confirm its card goes. Seed an empty card and clear it from Clean up.

## Out of Scope

- Deleting posts from the social platforms.
- Selecting several cards in a pipeline.
- Restoring a removed card.
- Fixing cards that get stuck in "publishing" when their post is deleted or moved during the day before the slot. Clean up can already release those.

## Further Notes

- Candidate 1 of the December 2026 architecture review covers a single owner for the queue item lifecycle. This spec fixes the visible problem without that restructuring.
