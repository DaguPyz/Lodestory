import assert from "node:assert/strict";
import {createServer} from "node:http";

const testKey = "lodestory-agent-desktop-fixture";
const firstModel = "gpt-6.2-sol";
const secondModel = "gpt-4.1-mini";

describe("Agent 模型配置", () => {
  const openModelSettings = async () => {
    await browser.waitUntil(() => browser.execute(() => !!window.__lodestoryLifecycleTest), {timeout: 30_000});
    await browser.execute(() => window.__lodestoryLifecycleTest.focusWindow());
    assert.equal(await browser.execute(() => window.__lodestoryLifecycleTest.openPluginSettings()), true);
    await (await $(".settings-navigation").$("button=模型")).click();
    await $("h2=模型配置").waitForDisplayed();
  };
  const closeModelSettings = async () => {
    await (await $(".agent-model-settings-footer")).$("button=关闭").click();
    await $("h2=模型配置").waitForDisplayed({reverse: true});
  };

  // Consecutive desktop specs can share the same window.
  afterEach(async () => {
    if (await $(".agent-model-settings-footer").isDisplayed()) await closeModelSettings();
  });

  it("切换厂商时更新本地图标和常用型号，允许在填写密钥前勾选型号", async function () {
    await openModelSettings();
    await $("button*=添加厂商").click();
    const fields = await $(".agent-model-settings-fields");
    const provider = await fields.$("button.ui-select-trigger");
    const url = await fields.$("input[type=url]");
    for (const [name, brand, model] of [
      ["Claude", "anthropic"], ["Gemini", "gemini"], ["MiMo", "mimo", "mimo-v2.6-pro"],
      ["MiniMax", "minimax", "MiniMax-M4"], ["GLM", "glm", "glm-5.4"], ["Kimi", "kimi", "kimi-k3.1-pro"],
      ["Qwen", "qwen", "qwen-plus"],
    ]) {
      await provider.click();
      await $('//*[@role="option" and normalize-space(.)="' + name + '"]').click();
      assert.equal(await browser.execute(async () => {
        const logo = document.querySelector(".agent-model-settings-provider[data-expanded] .agent-model-settings-provider-logo");
        const image = new Image();
        image.src = getComputedStyle(logo).backgroundImage.slice(4, -1).replace(/^["']|["']$/gu, "");
        await image.decode();
        return image.naturalWidth > 0 && logo.dataset.brand;
      }), brand);
      if (!model) continue;
      assert.equal(await url.getAttribute("readonly") === null, brand === "qwen");
      assert.equal(await $("form.agent-model-settings-catalog").isExisting(), false);
      await $("button*=常用型号").click();
      const chooser = await $("form.agent-model-settings-catalog");
      assert.equal(await (await chooser.$("code")).getText(), model);
    }
    if (process.env.LODESTORY_PRESETS_SHOT) await browser.saveScreenshot(process.env.LODESTORY_PRESETS_SHOT);
    await $(".agent-model-settings-catalog input[type=checkbox]").click();
    await $("button=添加所选型号").click();
    assert.equal(await $(".agent-model-settings-model-row code").getText(), "qwen-plus");
    await url.setValue("https://llm-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1");
    await $("button=恢复默认地址").click();
    assert.equal(await url.getValue(), "https://dashscope.aliyuncs.com/compatible-mode/v1");
  });

  it("按厂商获取和保存型号，并在对应型号显示连接测试结果", async function () {
    this.timeout(90_000);
    const requests = [];
    let modelError;
    const server = createServer(async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
      requests.push({url: request.url, method: request.method, authorization: request.headers.authorization,
        body});
      if (request.url === "/v1/gateway/models") {
        response.writeHead(404, {"Content-Type": "application/json"});
        response.end(JSON.stringify({error: {message: "Models endpoint unavailable."}}));
        return;
      }
      if (request.url === "/v1/models" && request.method === "GET") {
        response.writeHead(request.headers.authorization === "Bearer " + testKey ? 200 : 401,
          {"Content-Type": "application/json"});
        response.end(JSON.stringify({data: [firstModel, secondModel, firstModel, "unselected-model", testKey].map(id => ({id}))}));
        return;
      }
      if (body?.model === "A" && modelError) {
        response.writeHead(modelError.status, {"Content-Type": modelError.contentType ?? "application/json"});
        response.end(modelError.body);
        return;
      }
      response.writeHead(request.headers.authorization === "Bearer " + testKey ? 200 : 401,
        {"Content-Type": "application/json"});
      response.end(JSON.stringify({id: "resp_fixture", model: body.model, object: "response", status: "completed", output: []}));
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const baseUrl = "http://127.0.0.1:" + server.address().port + "/v1";
    let reference;
    try {
      await openModelSettings();
      await $("button*=添加厂商").click();
      const fields = await $(".agent-model-settings-fields");
      const provider = await fields.$("button.ui-select-trigger");
      const apiUrl = await fields.$("input[type=url]");
      await provider.click();
      await $('//*[@role="option" and normalize-space(.)="OpenAI"]').click();
      assert.equal(await apiUrl.getValue(), "https://api.openai.com/v1");
      assert.notEqual(await apiUrl.getAttribute("readonly"), null);
      assert.equal(await $('.agent-model-settings-provider-logo[data-brand="openai"]').isDisplayed(), true);
      await provider.click();
      await $('//*[@role="option" and normalize-space(.)="自定义兼容接口"]').click();
      assert.equal(await apiUrl.getAttribute("readonly"), null);
      await (await fields.$("input[type=text]")).setValue("OpenAI");
      await apiUrl.setValue(baseUrl);
      await (await fields.$("input[type=password]")).setValue(testKey);
      assert.equal(await $('.agent-model-settings-provider-logo:not([data-brand])').isDisplayed(), true);
      await $("button=收起配置").click();

      const firstPanel = () => $(".agent-model-settings-provider:first-child");
      const secondPanel = () => $(".agent-model-settings-provider:nth-child(2)");
      const fetchModels = async () => {
        await $('button[aria-label="从厂商获取"]').click();
        const catalog = await $("form.agent-model-settings-catalog");
        await catalog.waitForDisplayed();
        return catalog;
      };
      const chooser = await fetchModels();
      const options = [...await chooser.$$("li")];
      assert.deepEqual(await Promise.all(options.map(option => option.getText())), [firstModel, secondModel, "unselected-model"]);
      const search = await chooser.$("input[type=search]");
      await search.setValue("6.2-sol");
      await (await chooser.$("input[type=checkbox]")).click();
      await search.setValue("4.1-mini");
      await (await chooser.$("input[type=checkbox]")).click();
      await (await chooser.$("button=添加所选型号")).click();
      assert.deepEqual(requests[0], {url: "/v1/models", method: "GET", authorization: "Bearer " + testKey, body: null});

      const addModel = async modelId => {
        await $('button[aria-label="手动添加"]').click();
        const editor = await $(".agent-model-settings-add-model");
        await (await editor.$("input")).setValue(modelId);
        await (await editor.$("button=添加")).click();
      };
      await $("button*=添加厂商").click();
      const gatewayFields = await $(".agent-model-settings-fields");
      await (await gatewayFields.$("input[type=text]")).setValue("团队网关");
      await (await gatewayFields.$("input[type=url]")).setValue(baseUrl + "/gateway");
      await $("button=收起配置").click();
      assert.equal(await (await firstPanel().$(".agent-model-settings-provider-toggle")).getAttribute("aria-expanded"), "false");
      assert.equal(await (await firstPanel().$(".agent-model-settings-model-row")).isExisting(), false);
      await $('button[aria-label="从厂商获取"]').click();
      const catalogError = await $(".agent-model-settings-catalog [role=alert]");
      await catalogError.waitForDisplayed();
      assert.match(await catalogError.getText(), /此厂商地址未提供型号列表/u);
      assert.equal(await (await catalogError.$("code")).getText(), "HTTP 404");
      await addModel("gateway-writer");
      assert.match(await secondPanel().getText(), /gateway-writer/u);

      await (await firstPanel().$(".agent-model-settings-provider-toggle")).click();
      assert.equal(await (await secondPanel().$(".agent-model-settings-provider-toggle")).getAttribute("aria-expanded"), "false");
      const firstRow = () => $(".agent-model-settings-model-row:first-child");
      const actions = await browser.execute(() => {
        const panel = document.querySelector(".agent-model-settings-provider[data-expanded]");
        const buttons = panel.querySelectorAll(".agent-model-settings-model-actions button");
        return Array.from(buttons, button => ({
          title: button.title, iconOnly: !!button.querySelector("svg.icon") && !button.textContent.trim(),
        }));
      });
      assert.deepEqual(actions.map(action => action.title), [
        "从厂商获取", "手动添加",
        "设为默认", "测试连接", "删除型号 " + firstModel,
        "设为默认", "测试连接", "删除型号 " + secondModel,
      ]);
      assert.ok(actions.every(action => action.iconOnly));
      await (await firstRow().$(`button[aria-label="将 ${firstModel} 设为默认"]`)).click();
      const testFirstModel = async () => {
        await (await firstRow().$(`button[aria-label="测试连接 ${firstModel}"]`)).click();
        await (await firstRow().$(".agent-model-settings-notice[data-tone=success]")).waitForDisplayed({timeout: 25_000});
      };
      await testFirstModel();
      if (process.env.LODESTORY_UI_SHOT) {
        await browser.execute(() => document.activeElement?.blur());
        await browser.saveScreenshot(process.env.LODESTORY_UI_SHOT);
      }
      const layout = await browser.execute(() => {
        const section = document.querySelector(".settings-section");
        const sectionRect = section.getBoundingClientRect();
        const heading = section.querySelector("h2").getBoundingClientRect();
        const lastRow = section.querySelector(".agent-model-settings-provider:last-child").getBoundingClientRect();
        return {sectionWidth: section.clientWidth, scrollWidth: section.scrollWidth,
          aboveHeading: heading.top - sectionRect.top, belowProviders: sectionRect.bottom - lastRow.bottom};
      });
      assert.ok(layout.scrollWidth <= layout.sectionWidth && layout.aboveHeading >= 0 && layout.belowProviders >= 0,
        JSON.stringify(layout));
      const readSettings = () => browser.execute(async () =>
        (await window.__lodestoryLifecycleTest.invokeBackend("read_app_settings")).document.overrides["agent.modelSettings"]);
      const saveChanges = async () => {
        await $("button=保存更改").click();
        await browser.waitUntil(async () => (await $(".agent-model-settings-footer .agent-model-settings-notice").getText())
          .includes("已保存模型配置"));
        return readSettings();
      };
      const saved = await saveChanges();
      const connection = saved.connections.find(item => item.baseUrl === baseUrl);
      reference = connection?.credentialRef;
      assert.match(reference, /^cred_/);
      assert.equal(connection.provider, "custom");
      assert.equal(connection.protocol, "responses");
      assert.deepEqual(connection.models.map(item => item.modelId), [firstModel, secondModel]);
      assert.deepEqual(saved.connections[1].models.map(item => item.modelId), ["gateway-writer"]);
      assert.equal(saved.defaultModel.connectionId, connection.id);
      assert.equal(saved.defaultModel.modelConfigId, connection.models[0].id);
      assert.equal(JSON.stringify(saved).includes(testKey), false);

      await closeModelSettings();
      await openModelSettings();
      await $("button=配置厂商").click();
      assert.equal(await (await $(".agent-model-settings-fields input[type=password]")).getValue(), "");
      assert.equal(await (await $(".agent-model-settings-fields input[type=password]")).getAttribute("placeholder"), "已配置");
      await $("button=收起配置").click();
      const refreshed = await fetchModels();
      assert.equal(await (await refreshed.$("li")).getText(), "unselected-model");
      assert.deepEqual(requests.at(-1), {url: "/v1/models", method: "GET", authorization: "Bearer " + testKey, body: null});
      await (await refreshed.$("button=取消")).click();
      await testFirstModel();
      assert.equal(requests.at(-1).url, "/v1/responses");
      assert.equal(requests.at(-1).method, "POST");
      assert.equal(requests.at(-1).authorization, "Bearer " + testKey);
      assert.equal(requests.at(-1).body.model, firstModel);
      assert.equal(requests.at(-1).body.store, false);
      await addModel("A");

      const failures = [
        {
          status: 404,
          body: JSON.stringify({error: {code: "model_not_found", message: `Model A is not enabled for this project. Key ${testKey}`}}),
          summary: "模型「A」不存在，或当前 API Key 无权使用。",
          details: "HTTP 404 · model_not_found",
          message: "Model A is not enabled for this project. Key [redacted]",
        },
        {
          status: 404, contentType: "text/html", body: "<h1>Not Found</h1>",
          summary: "未找到请求的资源", details: "HTTP 404", excluded: "<h1>",
        },
        {
          status: 401,
          body: JSON.stringify({error: {code: "invalid_api_key", message: "Incorrect API key provided: masked-credential"}}),
          summary: "认证失败", details: "HTTP 401 · invalid_api_key", excluded: "masked-credential",
        },
        {
          status: 403, body: JSON.stringify({error: {type: "forbidden"}}),
          summary: "服务商拒绝访问", details: "HTTP 403 · forbidden",
        },
        {
          status: 400, body: JSON.stringify({error: {code: "unsupported_parameter", message: "Parameter 'store' is unsupported."}}),
          summary: "服务商拒绝了请求参数", details: "HTTP 400 · unsupported_parameter",
          message: "Parameter 'store' is unsupported.",
        },
        {
          status: 429, body: JSON.stringify({error: {code: "insufficient_quota"}}),
          summary: "API 额度不足", details: "HTTP 429 · insufficient_quota",
        },
        {
          status: 200,
          body: JSON.stringify({id: "resp_fixture", model: "A", object: "response", status: "failed", output: [], error: {
            code: "server_error", message: "The service failed to initialize the model.",
          }}),
          summary: "模型服务未能完成请求", details: "HTTP 200 · server_error",
          message: "The service failed to initialize the model.",
        },
      ];
      for (const failure of failures) {
        modelError = failure;
        await $('button[aria-label="测试连接 A"]').click();
        const alert = await $(".agent-model-settings-model-row:last-child [role=alert]");
        await alert.waitForDisplayed();
        const notice = await alert.getText();
        assert.ok(notice.includes(failure.summary), notice);
        assert.equal(await (await alert.$("code")).getText(), failure.details);
        if (failure.message) assert.ok(notice.includes(failure.message), notice);
        if (failure.excluded) assert.equal(notice.includes(failure.excluded), false);
        assert.equal(notice.includes(testKey), false);
      }
      assert.equal(requests.filter(({body}) => body?.model === "A").length, failures.length);
      assert.equal(await (await firstRow().$(".agent-model-settings-notice[data-tone=success]")).isDisplayed(), true);

      await $("button=配置厂商").click();
      await $(".agent-model-settings-fields .ui-select-trigger").click();
      await $('//*[@role="option" and normalize-space(.)="OpenAI"]').click();
      await (await firstPanel().$(".agent-model-settings-provider-toggle")).click();
      await (await secondPanel().$(".agent-model-settings-provider-toggle")).click();
      await $("button=配置厂商").click();
      await $(".agent-model-settings-fields input[type=url]").setValue("https://api.deepseek.com/v1");
      assert.equal(await (await secondPanel().$('.agent-model-settings-provider-logo[data-brand="deepseek"]')).isDisplayed(), true);
      await $(".agent-model-settings-fields input[type=text]").setValue("DeepSeek");
      await (await secondPanel().$(".agent-model-settings-provider-toggle")).click();
      const logos = await browser.execute(async () => {
        const root = document.documentElement;
        const original = root.dataset.uiTheme;
        const load = async theme => {
          root.dataset.uiTheme = theme;
          return Promise.all(Array.from(document.querySelectorAll(".agent-model-settings-provider-logo"), async logo => {
            const css = getComputedStyle(logo).backgroundImage;
            const src = css.slice(4, -1).replace(/^["']|["']$/gu, "");
            const image = new Image();
            image.src = src;
            await image.decode();
            return {brand: logo.dataset.brand, src, width: image.naturalWidth};
          }));
        };
        try {
          const dark = await load("dark");
          const light = await load("light");
          return {brands: dark.map(logo => logo.brand), allLoaded: [...dark, ...light].every(logo => logo.width > 0),
            openAiThemeChanges: dark[0].src !== light[0].src};
        } finally {
          root.dataset.uiTheme = original;
        }
      });
      assert.deepEqual(logos, {brands: ["openai", "deepseek"], allLoaded: true, openAiThemeChanges: true});
      if (process.env.LODESTORY_PROVIDER_LOGO_SHOT) {
        await browser.execute(() => document.activeElement?.blur());
        await browser.saveScreenshot(process.env.LODESTORY_PROVIDER_LOGO_SHOT);
      }

      await closeModelSettings();
      await openModelSettings();
      const deleteFirst = () => $(`button[aria-label="删除型号 ${firstModel}"]`);
      await deleteFirst().click();
      const description = () => $('.ui-dialog[data-ui-dialog-size="narrow"] .ui-dialog-description');
      assert.ok((await description().getText()).includes("默认模型也将清空"));
      await $("button=取消").click();
      await $("button=确认删除").waitForDisplayed({reverse: true});
      assert.equal(await $("button=保存更改").isEnabled(), false);
      await deleteFirst().click();
      await $("button=确认删除").click();
      assert.equal(await deleteFirst().isExisting(), false);
      assert.equal(await (await firstRow().$("code")).getText(), secondModel);
      assert.deepEqual(await readSettings(), saved);
      const afterModel = await saveChanges();
      assert.equal(afterModel.defaultModel, null);
      assert.deepEqual(afterModel.connections[0], {...connection, models: [connection.models[1]]});

      await $("button=配置厂商").click();
      await $("button=删除厂商").click();
      assert.ok((await description().getText()).includes("OpenAI"));
      await $("button=确认删除").click();
      assert.deepEqual(await readSettings(), afterModel);
      const afterProvider = await saveChanges();
      assert.deepEqual(afterProvider.connections, [saved.connections[1]]);
    } finally {
      try {
        if (reference) await browser.execute(ref => window.__lodestoryLifecycleTest.invokeBackend("remove_agent_model_credential", {reference: ref}), reference);
      } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
    }
  });
});
