import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import puppeteer from "puppeteer-core";

const base = new URL(process.env.MM_SERVICESETTINGS_SITEURL);
assert.ok(
  ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname),
  "Use a disposable local Mattermost instance",
);
const site = base.href.replace(/\/$/, "");
const { id } = JSON.parse(
  await readFile(new URL("../../plugin.json", import.meta.url), "utf8"),
);
const team = process.env.MATTERMOST_DEV_TEAM || "example-org";
const loginId = process.env.MM_ADMIN_USERNAME;
const password = process.env.MM_ADMIN_PASSWORD;
assert.ok(
  loginId && password && process.env.CHROME_BIN,
  "Set MM_ADMIN_USERNAME, MM_ADMIN_PASSWORD and CHROME_BIN",
);
const plugin = `${site}/plugins/${id}`;
const configURL = `${plugin}/api/v1/admin/webhook-config`;
const saveURL = `${plugin}/api/v1/admin/webhook-tokens`;
const editor = ".timeline-token-settings";
const firstRow = `${editor} fieldset`;
const secret = randomUUID();
const externalId = randomUUID();
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(30_000);
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(`${site}/api/v4/system/ping`);
  const version = await page.evaluate(
    async (url, login_id, password) => {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "XMLHttpRequest",
        },
        body: JSON.stringify({ login_id, password }),
      });
      if (!response.ok)
        throw new Error(`Login failed: HTTP ${response.status}`);
      return response.headers
        .get("X-Version-Id")
        ?.split(".")
        .slice(0, 3)
        .join(".");
    },
    `${site}/api/v4/users/login`,
    loginId,
    password,
  );
  async function submitDraft(tab, revision, tokens) {
    return tab.evaluate(
      async (url, expected_revision, tokens) => {
        const csrf = document.cookie
          .split("; ")
          .find((part) => part.startsWith("MMCSRF="))
          ?.slice("MMCSRF=".length);
        const response = await fetch(url, {
          method: "PUT",
          headers: {
            "X-Requested-With": "XMLHttpRequest",
            "Content-Type": "application/json",
            ...(csrf ? { "X-CSRF-Token": csrf } : {}),
          },
          body: JSON.stringify({ expected_revision, tokens }),
        });
        return response.status;
      },
      saveURL,
      revision,
      tokens,
    );
  }
  async function getJSON(url) {
    return page.evaluate(async (path) => {
      const r = await fetch(path);
      if (!r.ok) throw new Error(`GET failed: HTTP ${r.status}`);
      return r.json();
    }, url);
  }
  async function openEditor(tab) {
    await tab.goto(consoleURL, { waitUntil: "networkidle2" });
    await tab.waitForFunction(
      () =>
        document.querySelector(".get-app__buttons a[href]") ||
        document.querySelector(".timeline-token-settings"),
    );
    if (new URL(tab.url()).pathname.endsWith("/landing")) {
      await tab.$eval("input[type=checkbox]", (input) => input.click());
      await tab.$$eval(".get-app__buttons a", (links) => {
        const link = links.find(
          (item) => new URL(item.href).protocol === window.location.protocol,
        );
        if (!link) throw new Error("Missing browser navigation link");
        link.click();
      });
    }
    await tab.waitForSelector(`${addButton}:enabled`);
    assert.equal(new URL(tab.url()).pathname, new URL(consoleURL).pathname);
  }
  async function save(tab = page, expected = 200) {
    const [response] = await Promise.all([
      tab.waitForResponse(
        (r) => r.url() === saveURL && r.request().method() === "PUT",
      ),
      tab.$eval(
        `${editor} .timeline-token-settings__button--primary:enabled`,
        (e) => e.click(),
      ),
    ]);
    assert.equal(response.status(), expected, "Token list update");
    if (expected === 200) {
      await tab.waitForFunction(
        (sel) => document.querySelector(sel)?.disabled,
        {},
        `${editor} .timeline-token-settings__button--primary`,
      );
    }
  }
  async function postEvent(signed) {
    const body = JSON.stringify({
      title: "Token editor smoke test",
      channels: ["town-square"],
      external_id: externalId,
    });
    const headers = { "Content-Type": "application/json" };
    if (signed) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      headers["X-Timeline-Timestamp"] = timestamp;
      headers["X-Timeline-Signature"] =
        `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
    } else {
      headers["X-Webhook-Secret"] = secret;
    }
    const r = await fetch(
      `${plugin}/webhook?team_id=${encodeURIComponent(team)}`,
      { method: "POST", headers, body },
    );
    return r.status;
  }

  const before = await getJSON(configURL);
  assert.equal(
    before.tokens.length,
    0,
    "Smoke requires an empty credential list on a disposable instance",
  );
  assert.equal(
    before.require_signed_webhooks,
    false,
    "Smoke starts with global signing disabled",
  );
  const consoleURL = `${site}/admin_console/plugins/plugin_${id}`;
  const addButton = `${editor} .timeline-token-settings__actions button:first-child`;
  await openEditor(page);
  await page.$eval(addButton, (e) => e.click());
  await page.waitForSelector(`${firstRow} input[type=text]`, { visible: true });
  await page.type(`${firstRow} input[type=text]`, "sample-integration");
  await page.type(`${firstRow} input[type=password]`, secret);
  await save();
  await page.waitForFunction(() =>
    document
      .querySelector(".timeline-admin-settings__tokens")
      ?.textContent.includes("sample-integration"),
  );
  assert.equal(await postEvent(false), 201);
  const masked = await page.evaluate(
    async (url, id) => {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`Config read failed: HTTP ${r.status}`);
      const value = (await r.json()).PluginSettings.Plugins[id].webhooktokens;
      return value === "*".repeat(32);
    },
    `${site}/api/v4/config`,
    id,
  );
  assert.equal(masked, true, "Host masks the saved secret setting");
  await page.reload({ waitUntil: "networkidle2" });
  await page.waitForSelector(`${firstRow} input[type=text]:enabled`);
  assert.equal(
    await page.$eval(`${firstRow} input[type=text]`, (e) => e.value),
    "sample-integration",
  );
  assert.ok(
    await page.$eval(`${firstRow} input[type=password]`, (e) => !e.value),
    "Existing secret stays out of the input",
  );
  if (process.env.TIMELINE_SMOKE_SCREENSHOT) {
    await (await page.$(editor)).screenshot({
      path: process.env.TIMELINE_SMOKE_SCREENSHOT,
    });
  }
  // Keep the original snapshot open in a second admin tab.
  const stale = await browser.newPage();
  await openEditor(stale);
  await stale.type(`${firstRow} textarea`, "off-topic");
  await page.type(`${firstRow} textarea`, "town-square,off-topic");
  await page.$eval(
    `${firstRow} input[type=checkbox][aria-label*="signature"]`,
    (e) => e.click(),
  );
  await save();
  const after = await getJSON(configURL);
  assert.equal(after.tokens.length, 1);
  assert.equal(Object.hasOwn(after.tokens[0], "secret"), false);
  assert.deepEqual(after.tokens[0].channels, ["town-square", "off-topic"]);
  assert.equal(after.tokens[0].require_signature, true);
  assert.equal(
    await postEvent(false),
    401,
    "Updated token now requires a signature",
  );
  assert.equal(
    await postEvent(true),
    200,
    "Signed sender retains its original secret after saving scope",
  );
  await save(stale, 409);
  await stale.waitForSelector(`${editor} [role=alert]`);
  assert.deepEqual((await getJSON(configURL)).tokens, after.tokens);
  await stale.close();

  // Two simultaneous conditional writes to the whole list may produce only one winner.
  const proposal = (channels) => [{ ...after.tokens[0], channels, secret: "" }];
  const competing = await Promise.all([
    submitDraft(page, after.revision, proposal(["town-square"])),
    submitDraft(page, after.revision, proposal(["off-topic"])),
  ]);
  assert.deepEqual(competing.sort(), [200, 409]);
  await page.reload({ waitUntil: "networkidle2" });
  await page.waitForSelector(`${firstRow} input[type=text]:enabled`);

  await page.$eval(
    `${firstRow} .timeline-token-settings__button--danger`,
    (e) => e.click(),
  );
  await save();
  assert.equal((await getJSON(configURL)).tokens.length, 0);
  console.log(
    `Mattermost ${version}: create, masked reload, scope/signing update, delivery, stale and simultaneous draft rejection, and removal passed`,
  );
} finally {
  await browser.close();
}
