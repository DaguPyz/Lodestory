import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import path from "node:path";
import {runToolConversation} from "./toolConversation.mjs";

describe("Agent 时间线工具", () => {
  it("在真实会话中执行九个工具并验证批量授权与拒绝删除", async function () {
    this.timeout(90000);
    const line = results => results.createTimeline.value.timelineId;
    const ids = results => results.createTimelineEvents.value.eventIds;
    const steps = [
      ["createTimeline", () => ({title: "故乡"})],
      ["updateTimeline", r => ({timelineId: line(r), title: "归途"})],
      ["updateTimelineAxis", r => ({timelineId: line(r), origin: 100})],
      ["createTimelineEvents", r => ({timelineId: line(r), events: [{title: "离家", offset: -2}, {title: "返乡", offset: 3}]})],
      ["updateTimelineEvents", r => ({timelineId: line(r), events: [{id: ids(r)[1], important: true}]})],
      ["queryTimelines", () => ({keyword: "归途"})],
      ["queryTimelineEvents", r => ({timelineId: line(r), important: true})],
      ["deleteTimelineEvents", r => ({timelineId: line(r), eventIds: [ids(r)[0]]})],
      ["deleteTimeline", r => ({timelineId: line(r)})],
    ];
    await runToolConversation({
      steps, prompt: "创建时间线、整理事件并检查结果",
      previews: [["新建时间线"], ["修改时间线"], ["的时间轴"], ["新增 2 个事件"], ["修改 1 个事件"], ["删除 1 个事件"],
        ["删除时间线", true, /1 个事件将从作品中移除/]],
      async verify(results, root) {
        for (const [name] of steps) assert.equal(results[name].ok, name !== "deleteTimeline", name);
        assert.equal(results.queryTimelines.value.timelines[0].eventCount, 2);
        assert.equal(results.queryTimelineEvents.value.events[0].value, 103);
        assert.equal(results.queryTimelineEvents.value.total, 1);
        const read = async dir => JSON.parse(await readFile(path.join(root, dir, line(results) + ".json"), "utf8"));
        assert.equal((await read("outline-design/timelines")).title, "归途");
        assert.equal((await read("timeline/axes")).origin, 100);
        assert.deepEqual((await read("timeline/events")).events.map(e => e.title), ["返乡"]);
      },
    });
  });
});
