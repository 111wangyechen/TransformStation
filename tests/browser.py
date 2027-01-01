import os
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    browser = pw.chromium.launch(channel="msedge",headless=True)
    page = browser.new_page(viewport={"width":1440,"height":900})
    page.set_default_timeout(12000)
    errors=[]
    page.on('pageerror',lambda error:errors.append(str(error)))
    page.goto("http://127.0.0.1:"+os.getenv('STATION_PORT','4173'))
    def click(text):
        page.get_by_role('button', name=text, exact=True).first.click()
    click("新建项目")
    page.locator('[name=name]').fill("本地演示测试")
    click("创建")
    page.locator('[data-act=template]').last.click()
    click("预览发送 ↗")
    page.locator('#preview').get_by_text("离线",exact=False).count()
    page.wait_for_function("document.querySelector('#preview')?.textContent.length>0")
    click("确认发送")
    click("确认方案与执行")
    page.wait_for_function("document.querySelector('#preview')?.textContent.length>0")
    click("确认方案并执行")
    click("检查文件")
    click("确认写入")
    click("验收完成")
    page.reload()
    click("文件与版本")
    click("查看文件")
    click("demo.md")
    assert "TransformStation" in page.locator('dialog pre').inner_text()
    assert not errors, errors
    browser.close()
    print("Browser flow passed")
