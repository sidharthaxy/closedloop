# ClosedLoop privacy policy

Effective 16 December 2026.

ClosedLoop is an Atlassian Forge app for Jira and Confluence, built by an independent developer for
Atlassian Codegeist 2026. This page explains what personal data it handles, where that data lives, and how
to remove it.

## Summary
- ClosedLoop runs entirely on Atlassian's Forge platform. It has no server of its own, and it makes no calls
  to any outside service.
- It stores Atlassian account IDs and plant operator IDs. It does not store names, email addresses,
  passwords or payment details.
- The developer cannot see your data. Only your Atlassian site, through the app, can read it.

## What ClosedLoop stores
**Atlassian account IDs** (Atlassian's anonymous user identifiers, not names), only when a person:
- approves or rejects an SOP change;
- closes a CAPA as a manager;
- is chosen as a shift supervisor;
- uploads or switches machine-learning station scores;
- sees or dismisses the guided tour (to remember whether to show it again).

**Operator IDs** from the roster and training files you import (for example `OP-1042`). ClosedLoop uses them
only to work out training coverage and to list who still needs training on a training task. It never stores
operator names, and never shows operator IDs in shift briefs, charts or agent answers.

**Production and quality data** you import or the app computes: parts made, defects per station and shift,
CAPA verdicts, SOP change drafts and decisions. This is not personal data.

Names shown in the app (for example "approved by …") are looked up from Atlassian when the page opens. They
are not stored by ClosedLoop.

## Where it is stored
- In Forge SQL, the database Atlassian hosts for each installation of the app, in the same data residency
  location as your Jira site. No other site and no other app can read it.
- As content on your own site: CAPA and training issues in Jira, and SOP, shift-brief and audit-pack pages
  in Confluence. That content is yours and follows your site's own permissions and retention.
- The ClosedLoop agent in Rovo reads ClosedLoop's data through the app's actions. Rovo is an Atlassian
  service and processes that data under Atlassian's terms.

## How it is used
Only to provide the app's features: detecting defect spikes, verifying CAPAs, tracking training, and showing
who made each decision in the audit trail. ClosedLoop does not sell, share, profile or advertise with any
data, and does not use it to train any model.

## Removing data
- **Remove demo data** on the Demo tab deletes everything the demo created.
- **Undo** on the Data tab removes an import, and an uploaded score version can be deleted there.
- **Uninstalling** the app removes access to its database. Atlassian then deletes it under its standard data
  retention policy, as described in Atlassian's Forge documentation on hosted storage.
- Jira issues and Confluence pages the app created stay on your site after uninstalling. Delete them like any
  other content if you no longer want them.

## Changes and contact
Changes to this policy will be posted on this page with a new effective date. For questions about this policy
or your data, open an issue at https://github.com/sidharthaxy/closedloop/issues.
