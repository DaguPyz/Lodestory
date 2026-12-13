import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import path from "node:path";
import {runToolConversation} from "./toolConversation.mjs";

describe("Agent 资产工具", () => {
  it("通过对话管理模板、字段和对象，拒绝最后的模板删除", async function () {
    this.timeout(90000);
    const type = r => r.createAssetTemplate.value.templateId;
    const age = r => r.createAssetTemplateFields.value.fieldIds[0];
    const ids = r => r.createAssets.value.assetIds;
    const steps = [
      ["createAssetTemplate", () => ({name: "角色"})],
      ["updateAssetTemplate", r => ({templateId: type(r), name: "人物"})],
      ["createAssetTemplateFields", r => ({templateId: type(r), fields: [{title: "年龄", valueType: "number", defaultValue: 18}]})],
      ["updateAssetTemplateFields", r => ({templateId: type(r), fields: [{id: age(r), title: "实际年龄"}]})],
      ["queryAssetTemplates", () => ({keyword: "人物"})],
      ["createAssets", r => ({templateId: type(r), assets: [{name: "林舟"}, {name: "林川"}]})],
      ["updateAssets", r => ({assets: [{id: ids(r)[0], values: [{fieldId: age(r), value: 32}]}]})],
      ["queryAssets", r => ({templateId: type(r), filters: [{fieldId: age(r), op: "gt", value: 30}]})],
      ["deleteAssetTemplateFields", r => ({templateId: type(r), fieldIds: [age(r)]})],
      ["deleteAssets", r => ({assetIds: ids(r)})],
      ["deleteAssetTemplate", r => ({templateId: type(r)})],
    ];
    await runToolConversation({
      steps, prompt: "整理人物模板和角色资料",
      previews: [["新建资产模板"], ["修改资产模板"], ["新增 1 个模板字段"], ["修改 1 个模板字段"],
        ["新增 2 个资产", false, /实际年龄：18/], ["修改 1 个资产", false, /实际年龄：32/],
        ["删除 1 个模板字段", false, /清除 2 个对象/], ["删除 2 个资产"], ["删除资产模板", true]],
      async verify(results, root) {
        for (const [name] of steps) assert.equal(results[name].ok, name !== "deleteAssetTemplate", name);
        assert.equal(results.queryAssetTemplates.value.templates[0].fields[0].title, "实际年龄");
        assert.deepEqual(results.queryAssets.value.assets.map(a => a.name), ["林舟"]);
        const read = async file => JSON.parse(await readFile(path.join(root, "assets", file + ".json"), "utf8"));
        assert.equal((await read("templates"))[0].name, "人物");
        assert.deepEqual((await read("templates/" + type(results))).fields, []);
        assert.deepEqual((await read("objects/" + type(results))).assets, []);
      },
    });
  });
});
