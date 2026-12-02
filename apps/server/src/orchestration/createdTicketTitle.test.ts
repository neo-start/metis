import { expect, it } from "vitest";
import { createdTicketThreadTitle } from "./createdTicketTitle.ts";

const request =
  "创建 ticket 然后我们一起来聊一下，怎么处理这个实现这个功能，你先给我你的想法，然后我来评审";
const created = "[APP-20 · 关注官方社媒送 100 credits](https://linear.app/team/issue/APP-20)";
const related = "[APP-10 · 产品页社媒入口](https://linear.app/team/issue/APP-10)";
const title = "APP-20：关注官方社媒送 100 credits";

it("uses the confirmed new issue when the same paragraph links an existing issue", () => {
  const final = `已创建 ${created}，状态为 Todo。已关联现有的 ${related}，这次的工单负责领取流程和奖励到账。`;
  expect(createdTicketThreadTitle(request, final)).toBe(title);
});

it.each([
  ["Create a ticket", `Created **${created}**.`, title],
  ["我们来创建一个 ticket", `已创建 ${created}`, title],
  ["给这个功能建个工单", `已创建 ${created}`, title],
  ["请创建一个新的 Ticket", "已创建 APP-20: 关注官方社媒送 100 credits", title],
  ["创建工单", "已创建 APP-20：导出: CSV", "APP-20：导出: CSV"],
  ["Please open a Linear issue", "I created APP-20: Add CSV export", "APP-20：Add CSV export"],
  [
    "Create a ticket",
    "Created [Export to CSV](https://linear.app/team/issue/APP-2/stale-slug).",
    "APP-2：Export to CSV",
  ],
  [
    "Create a ticket",
    "Created [APP-2](https://linear.app/team/issue/APP-2/old) — Add CSV export",
    "APP-2：Add CSV export",
  ],
])("reads the displayed title in %s → %s", (user, final, expected) => {
  expect(createdTicketThreadTitle(user, final)).toBe(expected);
});

it.each([
  ["创建 ticket，但保留会话名", `已创建 ${created}`],
  ["新建工单，会话标题设为发布计划", `已创建 ${created}`],
  ["Create a ticket but keep the thread title", `Created ${created}`],
  ["Open an issue and call this chat Testing", `Created ${created}`],
  ["用户说“我们来创建一个 ticket”是什么意思？", `已创建 ${created}`],
  ["> 给这个功能建个工单", `已创建 ${created}`],
  [request, "Created [here](https://linear.app/team/issue/APP-20/a-slug)"],
  ["不要创建工单", `已创建 ${created}`],
  ["Explain how to create a ticket", `Created ${created}`],
  [request, `未创建。请参考 ${related}`],
  [request, `已关联现有的 ${related}`],
  [request, `已创建 ${created} 和 ${related}`],
  [request, `Created ${created}\nCreated ${related}`],
  [request, `已创建 ${created}。已创建 ${related}`],
  [request, "Created [APP-10](https://linear.app/team/issue/APP-20)"],
  [request, "Created [APP-20 · Wrong](https://linear.app/team/issue/APP-30)"],
  [request, "Created [APP-20](https://linear.app/team/issue/APP-20/guessable-slug)"],
  [request, "Created [APP-20 · Something](https://example.com/team/issue/APP-20)"],
  [request, `Example receipt:\n\`\`\`\nCreated ${created}\n\`\`\``],
  [request, `> Created ${created}`],
])("ignores ambiguous, quoted or unrelated receipts", (user, final) => {
  expect(createdTicketThreadTitle(user, final)).toBeNull();
});
