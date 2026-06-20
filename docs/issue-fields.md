# Issue output fields

Reference captured from a real issue.

By default, `tracker-cli issue <issue-key>` returns only `summary`,
`description`, and `comments`. Use `-f all` to include every field returned by
the issue endpoint plus fetched comments.

| Field                                    | Shape                                                                                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `67af09f26d416e0871ba3318--groomingDate` | string                                                                                                                                |
| `assignee`                               | object (`cloudUid`, `display`, `id`, `passportUid`, `self`)                                                                           |
| `boards`                                 | array of objects (`id`)                                                                                                               |
| `checklistDone`                          | number                                                                                                                                |
| `checklistItems`                         | array of objects (`checked`, `checklistItemType`, `id`, `text`, `textHtml`)                                                           |
| `checklistTotal`                         | number                                                                                                                                |
| `commentWithExternalMessageCount`        | number                                                                                                                                |
| `commentWithoutExternalMessageCount`     | number                                                                                                                                |
| `comments`                               | array of objects (`createdAt`, `createdBy`, `id`, `longId`, `self`, `text`, `transport`, `type`, `updatedAt`, `updatedBy`, `version`) |
| `components`                             | array of objects (`display`, `id`, `self`)                                                                                            |
| `createdAt`                              | string                                                                                                                                |
| `createdBy`                              | object (`cloudUid`, `display`, `id`, `passportUid`, `self`)                                                                           |
| `description`                            | string                                                                                                                                |
| `favorite`                               | boolean                                                                                                                               |
| `followers`                              | array of objects (`cloudUid`, `display`, `id`, `passportUid`, `self`)                                                                 |
| `frontendEngineer`                       | object (`cloudUid`, `display`, `id`, `passportUid`, `self`)                                                                           |
| `id`                                     | string                                                                                                                                |
| `key`                                    | string                                                                                                                                |
| `lastCommentUpdatedAt`                   | string                                                                                                                                |
| `previousStatus`                         | object (`display`, `id`, `key`, `self`)                                                                                               |
| `previousStatusLastAssignee`             | object (`cloudUid`, `display`, `id`, `passportUid`, `self`)                                                                           |
| `priority`                               | object (`display`, `id`, `key`, `self`)                                                                                               |
| `qaEngineer`                             | object (`cloudUid`, `display`, `id`, `passportUid`, `self`)                                                                           |
| `queue`                                  | object (`display`, `id`, `key`, `self`)                                                                                               |
| `reviewer`                               | object (`cloudUid`, `display`, `id`, `passportUid`, `self`)                                                                           |
| `reviewers`                              | array of objects (`cloudUid`, `display`, `id`, `passportUid`, `self`)                                                                 |
| `self`                                   | string                                                                                                                                |
| `sprint`                                 | array of objects (`display`, `id`, `self`)                                                                                            |
| `start`                                  | string                                                                                                                                |
| `status`                                 | object (`display`, `id`, `key`, `self`)                                                                                               |
| `statusStartTime`                        | string                                                                                                                                |
| `statusType`                             | object (`display`, `id`, `key`)                                                                                                       |
| `storyPoints`                            | number                                                                                                                                |
| `summary`                                | string                                                                                                                                |
| `tags`                                   | array of strings                                                                                                                      |
| `type`                                   | object (`display`, `id`, `key`, `self`)                                                                                               |
| `updatedAt`                              | string                                                                                                                                |
| `updatedBy`                              | object (`cloudUid`, `display`, `id`, `passportUid`, `self`)                                                                           |
| `version`                                | number                                                                                                                                |
| `votes`                                  | number                                                                                                                                |
