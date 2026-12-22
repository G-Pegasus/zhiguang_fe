// 用本地 Chrome 和模拟接口验证生产构建。先执行 npm run build，再启动 npm run preview。
// npm install --prefix tests --no-save --package-lock=false playwright-core@1.66.1
// node tests/following-feed.mjs
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const base = process.env.APP_URL || "http://localhost:4173";
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage();
page.setDefaultTimeout(5000);
const button = name => page.getByRole("button", { name, exact: true });
const cards = page.locator('a[href^="/post/"]');
const article = id => ({
  id: String(id), title: "知文 " + id, description: "摘要", authorNickname: "作者",
  tags: [], images: [], visible: "public"
});
const user = { id: 1, nickname: "读者" };
const token = id => ({
  accessToken: "access-" + id, refreshToken: "refresh-" + id,
  accessTokenExpiresAt: new Date(Date.now() + 3600000).toISOString()
});
let mode = "renew";
let refreshes = 0;
let logouts = 0;
let release;
const requests = [];
const errors = [];
page.on("pageerror", error => errors.push(error.message));

await page.route("**/*", async route => {
  const url = new URL(route.request().url());
  if (url.origin !== base) return route.abort();
  if (!url.pathname.startsWith("/api/")) return route.continue();
  const send = (json, status = 200) => route.fulfill({ json, status });
  const path = url.pathname;
  if (path.endsWith("/auth/login")) return send({ user, token: token(0) });
  if (path.endsWith("/auth/me")) return send(user);
  if (path.endsWith("/auth/logout")) {
    logouts++;
    return route.fulfill({ status: 204 });
  }
  if (path.endsWith("/token/refresh")) {
    refreshes++;
    if (mode === "pending") await new Promise(resolve => { release = resolve; });
    if (mode === "denied") return send({}, 401);
    return send(token(refreshes));
  }
  if (path.endsWith("/detail/21")) return send(article(21));
  if (path.endsWith("/feed/following")) {
    const n = Number(url.searchParams.get("page"));
    requests.push(n);
    const auth = route.request().headers().authorization;
    if (mode === "renew" && n === 2 && auth === "Bearer access-0") return send({}, 401);
    if (["denied", "pending", "repeat"].includes(mode)) return send({}, 401);
    const items = Array.from({ length: 20 }, (_, i) => article((n - 1) * 20 + i + 1));
    if (mode === "removed" && n === 2) items.shift();
    return send({ items, page: n, size: 20, hasMore: n < 3 });
  }
  return send({});
});

async function login() {
  await button("去登录").click();
  await page.locator("#identifier").fill("13000000000");
  await page.locator("#code").fill("123456");
  await button("登录").click();
}

try {
  await page.goto(base + "/?feed=following");
  await login();
  await button("加载更多").click();
  await cards.nth(39).waitFor();
  assert.deepEqual(requests, [1, 2, 2]);
  assert.equal(refreshes, 1);
  assert.equal(logouts, 0);

  const anchor = page.locator('a[href="/post/21"]');
  await anchor.scrollIntoViewIfNeeded();
  const before = (await anchor.boundingBox()).y;
  await anchor.click();
  await page.waitForURL("**/post/21");
  await page.goBack();
  await cards.nth(39).waitFor();
  assert.deepEqual(requests.slice(-2), [1, 2]);
  assert.ok(Math.abs((await anchor.boundingBox()).y - before) < 3);
  await anchor.click();
  await page.waitForURL("**/post/21");
  mode = "removed";
  await page.goBack();
  await cards.nth(38).waitFor();
  assert.equal(await anchor.count(), 0);

  mode = "repeat";
  await button("加载更多").click();
  await button("重试").waitFor();
  assert.equal(refreshes, 2);
  assert.equal(await cards.count(), 39);
  assert.deepEqual(requests.slice(-2), [3, 3]);

  mode = "denied";
  await button("重试").click();
  await button("去登录").waitFor();
  assert.equal(await cards.count(), 0);
  assert.equal(logouts, 1);

  mode = "pending";
  await Promise.all([page.waitForRequest("**/token/refresh"), login()]);
  await button("退出").click();
  await button("去登录").waitFor();
  const response = page.waitForResponse("**/token/refresh");
  release();
  await (await response).finished();
  await page.reload();
  await button("去登录").waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS 续期重试、详情返回、可见性变化、重试上限、续期失败、退出竞态");
} finally {
  await browser.close();
}
