# Testing instructions (for the Devpost submission)

**Requirements**
- An Atlassian Cloud site where you are a site admin, with Jira, Confluence and Rovo enabled.
  A free Codegeist site from `forge site provision` works.
- No credentials or files needed: the demo factory brings its own data.

**Install (2 minutes)**
1. Open the installation link: <INSTALL_LINK>. Pick your site and install it on Jira and Confluence.
2. In Jira, open **Apps → ClosedLoop**. Go to **Setup** and click **Set up ClosedLoop**. Wait about a minute
   for every check to turn green. ClosedLoop creates its own CAPA project and QMS space; if those keys are
   taken it picks free ones and never touches your existing data.
3. Go to **Demo** and click **Load demo factory** (about a minute). It loads a synthetic plant: 25 stations,
   SOP pages, a roster, training records and 10 past CAPAs, through the same import, detection and verdict
   code as real files.

**Demo walk (about 10 minutes)**
1. **The spike.** On **Problems**, Line 2 · Station 32 (Shift B) has opened a CAPA by itself.
2. **Ask the agent.** Open Rovo Chat, choose **ClosedLoop Quality Agent** and ask
   *"Investigate the newest CAPA and propose a root cause."* It finds Shift B only 57% trained on SOP v4 and
   step 4 without a torque check. Ask *"Could the cause be operator error instead?"*: it refuses and keeps
   a systemic cause. Every number it gives comes from ClosedLoop's data, with an evidence id.
3. **Approve the SOP change.** Open the CAPA in Jira. In the **ClosedLoop** panel, review the before/after of
   step 4 and click **Approve and publish**: SOP v5 is published in Confluence, training tasks are created,
   and an English and Hindi shift brief is written. (If the panel is not visible, add it once from the
   issue's **Apps** button.)
4. **Mark Shift B trained** in the same panel. Once 90% are trained, the 90-day proof clock starts.
5. **Move time forward.** On **Demo**, move the slider to day **30**, **60** and **90**. The spike CAPA holds,
   is **Fixed** at day 90 and closes itself. An old CAPA closed as "operator error" comes back **Not fixed**
   at day 60 and reopens automatically.
6. **Try to cheat.** In Jira, try moving that "operator error" CAPA to Done: the workflow refuses without a
   Fixed verdict, or a manager's close with a systemic cause.
7. **Scorecard.** Open **Scorecard** to see which fixes held, by root-cause category.
8. **Clean up.** On **Demo**, click **Remove demo data**. It deletes only what the demo created and returns
   the date to today.

**Help on every screen:** the **i** button next to "Import data" starts a guided tour of the page you are on.

**If an app page stays on a grey placeholder,** your network is blocking Atlassian's app CDN: turn on
Cloudflare WARP or set DNS to 1.1.1.1, then reload.
