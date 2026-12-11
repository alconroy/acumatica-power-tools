import { test, expect, chromium } from '@playwright/test';
import path from 'node:path';
import os from 'node:os';
import { existsSync, mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

test('toolkit starts with one worker and its features render on fictional fixtures', async () => {
  const extensions = [path.resolve('dist/chrome')];
  const profile = mkdtempSync(path.join(os.tmpdir(), 'acumatica-extension-test-'));
  const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const executablePath = process.env.CHROME_PATH || (existsSync(edge) ? edge : undefined);
  const context = await chromium.launchPersistentContext(profile, {
    ...(executablePath ? { executablePath } : {}),
    // Chrome extensions require a headed persistent context. This still runs
    // unattended; the temporary profile is deleted after the assertion.
    headless: false,
    args: [
      '--disable-features=DisableLoadExtensionCommandLineSwitch',
      `--disable-extensions-except=${extensions.join(',')}`,
      `--load-extension=${extensions.join(',')}`
    ]
  });
  try {
    await expect.poll(() => context.serviceWorkers().filter(worker => worker.url().startsWith('chrome-extension://')).length, { timeout: 15_000 }).toBe(1);
    const workers = context.serviceWorkers().filter(worker => worker.url().startsWith('chrome-extension://'));
    const manifests = await Promise.all(workers.map(worker => worker.evaluate(async () => (await fetch(chrome.runtime.getURL('manifest.json'))).json())));
    expect(manifests.map(manifest => manifest.name)).toEqual(['Acumatica Power Tools']);
    expect(manifests.every(manifest => manifest.manifest_version === 3)).toBe(true);
    for (const manifest of manifests) {
      expect(manifest.optional_host_permissions).toEqual(['http://*/*', 'https://*/*']);
      expect(manifest.optional_permissions).toEqual(['webRequest']);
    }
    for (let index = 0; index < workers.length; index++) {
      const id = new URL(workers[index].url()).hostname;
      const page = await context.newPage();
      const errors: Error[] = [];
      page.on('pageerror', error => errors.push(error));
      await page.goto(`chrome-extension://${id}/panel.html`);
      await expect(page.locator('h1')).toBeVisible();
      expect(errors).toEqual([]);
      // Network monitoring is optional: the panel loads without it, and the browser accepts it as an optional permission.
      expect(await page.evaluate(async () => ({ api: typeof chrome.webRequest, granted: await chrome.permissions.contains({ permissions: ['webRequest'] }) }))).toEqual({ api: 'undefined', granted: false });
      if (manifests[index].name === 'Acumatica Power Tools') {
        await page.goto(`chrome-extension://${id}/options.html`);
        // Options shows the built-in Customizations colours, and a picked colour is saved to local storage at once.
        await page.emulateMedia({colorScheme:'light'});
        await expect(page.locator('#color-action')).toHaveValue('#a84a00');
        await expect(page.locator('#color-field')).toHaveValue('#b3261e');
        await expect(page.locator('#color-workflow')).toHaveValue('#1b6e3c');
        await page.locator('#color-workflow').fill('#0055ff');
        await expect.poll(()=>page.evaluate(async()=>(await chrome.storage.local.get('inventoryColors')).inventoryColors)).toEqual({workflow:'#0055ff'});
        expect(await page.locator('#color-preview .cz-workflow').evaluate(node=>getComputedStyle(node).color)).toBe('rgb(0, 85, 255)');
        await page.getByRole('button',{name:'Reset colours'}).click();
        await expect.poll(()=>page.evaluate(async()=>(await chrome.storage.local.get('inventoryColors')).inventoryColors)).toEqual({});
        await expect(page.locator('#color-workflow')).toHaveValue('#1b6e3c');
        await expect(page.locator('h1')).toBeVisible();
        expect(errors).toEqual([]);
      }
      await page.close();
    }
    // Execute the actual dist/chrome bridge/content payload on a fictional
    // fixture. The runtime transport is mocked; this is local behaviour only.
    const fixture = await context.newPage();
    await fixture.route('https://erp.example/**', route => route.fulfill({ contentType: 'text/html', body: '<title>Acumatica fixture</title><div aurelia-app="main"><qp-field><input id="fixture-field" value="fictional value"></qp-field></div>' }));
    await fixture.goto('https://erp.example/Main?ScreenId=SO301000');
    await fixture.evaluate(() => {
      const state = globalThis as any;
      state.fixtureMessages = []; state.fixtureListeners = [];
      Object.assign(state.chrome, { runtime: {
        sendMessage: async (message: unknown) => { state.fixtureMessages.push(message); },
        onMessage: { addListener: (listener: unknown) => state.fixtureListeners.push(listener), removeListener: (listener: unknown) => { state.fixtureListeners = state.fixtureListeners.filter((item: unknown) => item !== listener); } }
      }, storage: { local: { get: async () => ({ environmentProfiles: [] }) }, onChanged: { addListener() {}, removeListener() {} } } });
      (document.querySelector('qp-field') as any).au = { controller: { viewModel: {
        label: 'Description', effectiveControlType: 'qp-text',
        screenService: { siteMapScreenID: 'SO301000', model: { title: 'Sales Orders' } },
        controlState: { name: 'OrderDesc', viewModelName: 'Document', dacName: 'PX.Objects.SO.SOOrder', typeName: 'System.String' }
      } } };
    });
    await fixture.addScriptTag({ path: path.resolve('dist/chrome/bridge.js') });
    await fixture.addScriptTag({ path: path.resolve('dist/chrome/content.js') });
    await fixture.evaluate(() => (globalThis as any).fixtureListeners[0]({ type: 'TOOLKIT_START_INSPECTION', includeValue: false }));
    await fixture.locator('#fixture-field').hover();
    await fixture.locator('#fixture-field').click();
    await expect.poll(() => fixture.evaluate(() => (globalThis as any).fixtureMessages.find((message: any) => message.type === 'TOOLKIT_FIELD_RESULT')?.result.field.value)).toBe('OrderDesc');
    const result = await fixture.evaluate(() => (globalThis as any).fixtureMessages.find((message: any) => message.type === 'TOOLKIT_FIELD_RESULT').result);
    expect(result.dac.value).toBe('PX.Objects.SO.SOOrder');
    expect(result.currentValue.source).toBe('user-disabled');
    expect(result.currentValue.value).toBeUndefined();
    await fixture.addScriptTag({ path: path.resolve('dist/chrome/content.js') });
    expect(await fixture.evaluate(() => (globalThis as any).fixtureListeners.length)).toBe(1);
    await fixture.close();
    const shell=await context.newPage();
    await shell.setViewportSize({width:360,height:850});
    const shellErrors:Error[]=[];shell.on('pageerror',error=>shellErrors.push(error));
    await shell.setContent(readFileSync('apps/toolkit/public/panel.html','utf8').replace('<script src="panel.js"></script>',''));
    await shell.addStyleTag({path:path.resolve('dist/chrome/panel.css')});
    await shell.evaluate(()=>{
      const state=globalThis as any;state.panelMessages=[];state.openedUrls=[];state.permissionRequests=[];state.sessionData={};
      state.__siteMap={workspaces:[
        {workspaceID:'w1',title:'Sales Orders',subcategories:[{screens:[{screenID:'SO301000',title:'Sales Orders'},{screenID:'ABCD0001',title:'Fictional Order Review',url:'~/GenericInquiry/GenericInquiry.aspx?id=00000000-0000-4000-8000-00000000000a'},{screenID:'',title:'External help'}]}]},
        {workspaceID:'w2',title:'Receivables',subcategories:[{screens:[{screenID:'AR301000',title:'Invoices and Memos',url:'/ERP/Scripts/Screens/ReportScreen.html?id=fictional.rpx'},{screenID:'SO301000',title:'Sales Orders'}]}]}],
        unassignedScreens:[{screens:[{screenID:'GL401000',title:'Account Summary'}]}]};
      state.savedSettings={environmentProfiles:[{id:'fixture',name:'Fixture TEST',baseUrl:'https://erp.example/ERP',tenant:'Tenant A',kind:'TEST',color:'#0a6'},{id:'northwind',name:'Northwind Fire',baseUrl:'https://northwind.example',tenant:'Live',kind:'PROD',color:'#a00'},{id:'acme',name:'Acme Pumps',baseUrl:'https://acme.example',kind:'DEV',color:'#36c'}]};
      const event={addListener(){},removeListener(){}};
      state.chrome={runtime:{openOptionsPage:async()=>{},sendMessage:async()=>({ok:true}),onMessage:{addListener:(listener:any)=>state.panelMessages.push(listener)}},
        tabs:{query:async()=>[{id:7,url:'https://erp.example/ERP/t/Tenant%20A/Main?ScreenId=SO301000&OrderNbr=SO-FICTION-001'}],onActivated:event,onUpdated:event,create:async({url}:any)=>{state.openedUrls.push(url);},update:async()=>{},sendMessage:async()=>{}},
        scripting:{executeScript:async(injection:any)=>{
          // Rebuild an injected function from its source text, as the browser does, so the compiled code is proven self-contained.
          if(!injection.func) return [];
          return [{frameId:0,result:await new Function('return ('+injection.func.toString()+')')()(...(injection.args||[]))}];
        }},permissions:{onAdded:event,request:async(request:any)=>{state.permissionRequests.push(request);return true;}},webRequest:{},
        storage:{local:{get:async()=>state.savedSettings,set:async(value:any)=>Object.assign(state.savedSettings,value)},onChanged:event,
          session:{get:async(key:string)=>({[key]:state.sessionData[key]}),set:async(value:any)=>Object.assign(state.sessionData,value),remove:async(key:string)=>{delete state.sessionData[key];}}}};
    });
    await shell.addScriptTag({path:path.resolve('dist/chrome/panel.js')});
    await shell.getByRole('button',{name:'Links',exact:true}).click();
    await expect(shell.locator('[data-feature=links] [role=status]')).toHaveText('Open an Acumatica page first.');
    // The status sits below the list so a message never shifts the links.
    expect(await shell.evaluate(()=>{const list=document.querySelector('#screen-links')!,status=document.querySelector('[data-feature=links] [role=status]')!;return Boolean(list.compareDocumentPosition(status)&Node.DOCUMENT_POSITION_FOLLOWING);})).toBe(true);
    await expect(shell.getByRole('button',{name:'Generic Inquiries',exact:true})).toBeDisabled();
    // A new site sends no page context before access is granted; Capture falls back to the tab address.
    await shell.getByRole('button',{name:'Environment',exact:true}).click();
    await shell.getByRole('button',{name:'Capture this environment'}).click();
    const newSite=shell.locator('[data-feature=environment]');
    await expect(newSite.locator('[name=baseUrl]')).toHaveValue('https://erp.example/ERP/');
    await expect(newSite.locator('[name=tenant]')).toHaveValue('Tenant A');
    await expect(newSite.locator('[name=name]')).toHaveValue('');
    await expect(newSite.locator('[name=kind]')).toHaveValue('');
    await shell.getByRole('button',{name:'Links',exact:true}).click();
    await shell.evaluate(()=>{
      const state=globalThis as any;
      const available=(value:string)=>({state:'available',value,source:'fixture'});
      const page={url:'https://erp.example/ERP/Main?CompanyID=Tenant%20A&ScreenId=SO301000&OrderNbr=SO-FICTION-001',frame:'top',ui:'modern',screenId:available('SO301000'),screenName:available('Sales Orders'),tenant:available('Tenant A'),company:available('Fixture Company'),branch:{state:'unavailable'}};
      const nested={...page,url:'https://erp.example/ERP/Frames/Blank.aspx',frame:'same-origin-frame',screenId:{state:'unavailable'}};
      state.panelMessages[0]({type:'TOOLKIT_PAGE_READY',page},{tab:{id:7},frameId:0});
      state.panelMessages[0]({type:'TOOLKIT_PAGE_READY',page:nested},{tab:{id:7},frameId:4});
    });
    // A nested frame reporting after the top frame must not erase the Screen ID or the CompanyID tenant.
    await expect(shell.locator('#page-context')).toHaveText('SO301000 · modern UI');
    await expect(shell.locator('#environment-badge')).toHaveText('TEST · Fixture TEST');
    await expect(shell.locator('[data-feature=environment] #screen')).toHaveText('Current screen: SO301000');
    await expect(shell.getByRole('button',{name:'Generic Inquiries',exact:true})).toBeEnabled();
    await shell.getByRole('button',{name:'Trace',exact:true}).click();
    expect(await shell.evaluate(()=>(globalThis as any).openedUrls)).toEqual(['https://erp.example/ERP/Scripts/Trace/index.html']);
    await expect(shell.getByRole('button',{name:'Screens',exact:true})).toHaveCount(0);
    // Edit mode hides, reorders and adds links, and the layout is saved locally.
    const links=shell.locator('[data-feature=links]');
    await links.getByRole('button',{name:'Edit',exact:true}).click();
    await links.getByRole('button',{name:'Hide Generic Inquiries',exact:true}).click();
    await links.getByRole('button',{name:'Move Customization Projects up',exact:true}).click();
    await links.getByLabel('Label').fill('Service Orders');await links.getByLabel('Screen ID').fill('fs3001pl');
    await links.getByRole('button',{name:'Add link',exact:true}).click();
    await expect(links.locator('[role=status]')).toHaveText('Added “Service Orders”.');
    await links.getByRole('button',{name:'Done',exact:true}).click();
    await expect(links.locator('#screen-links button').first()).toHaveText('Customization Projects');
    await expect(links.getByRole('button',{name:'Generic Inquiries',exact:true})).toHaveCount(0);
    await links.getByRole('button',{name:'Service Orders',exact:true}).click();
    expect(await shell.evaluate(()=>(globalThis as any).openedUrls.at(-1))).toBe('https://erp.example/ERP/Main?ScreenId=FS3001PL');
    expect(await shell.evaluate(()=>(globalThis as any).savedSettings.linkLayout.slice(0,2))).toEqual([{id:'SM204505'},{id:'SM208000',hidden:true}]);
    await shell.getByRole('button',{name:'Environment',exact:true}).click();
    const environments=shell.locator('[data-feature=environment]');
    await expect(environments.locator('.environment-row')).toHaveCount(3);
    await expect(environments.locator('.environment-row.current')).toContainText('TEST · Fixture TEST');
    await environments.getByLabel('Find environment').fill('prod live');
    await expect(environments.locator('.environment-row')).toHaveCount(1);
    await expect(environments.locator('.environment-row')).toContainText('PROD · Northwind Fire');
    await expect(environments.locator('#environment-count')).toHaveText('1 of 3 environments');
    await environments.getByLabel('Find environment').fill('');
    await environments.getByRole('button',{name:'Capture this environment'}).click();
    await expect(environments.locator('[name=name]')).toHaveValue('');
    await expect(environments.locator('[name=baseUrl]')).toHaveValue('https://erp.example/ERP/');
    await expect(environments.locator('[name=tenant]')).toHaveValue('Tenant A');
    await expect(environments.locator('[name=kind]')).toHaveValue('');
    await expect(environments.locator('#status')).toContainText('already saved as TEST · Fixture TEST');
    // Pinned environments sit above the rest in their own order; the rest stay sorted by name.
    const rowNames=()=>environments.locator('.environment-text').evaluateAll(nodes=>nodes.map(node=>node.firstChild!.textContent));
    await expect.poll(rowNames).toEqual(['DEV · Acme Pumps','TEST · Fixture TEST','PROD · Northwind Fire']);
    await environments.getByRole('button',{name:'Pin PROD · Northwind Fire to the top'}).click();
    await environments.getByRole('button',{name:'Pin DEV · Acme Pumps to the top'}).click();
    await expect.poll(rowNames).toEqual(['PROD · Northwind Fire','DEV · Acme Pumps','TEST · Fixture TEST']);
    await expect(environments.getByRole('button',{name:'Pin DEV · Acme Pumps to the top'})).toHaveAttribute('aria-pressed','true');
    await expect(environments.getByRole('button',{name:'Move PROD · Northwind Fire up'})).toBeDisabled();
    await expect(environments.getByRole('button',{name:'Move TEST · Fixture TEST up'})).toHaveCount(0);
    await environments.getByRole('button',{name:'Move DEV · Acme Pumps up'}).click();
    await expect.poll(rowNames).toEqual(['DEV · Acme Pumps','PROD · Northwind Fire','TEST · Fixture TEST']);
    await expect(environments.getByRole('button',{name:'Move PROD · Northwind Fire down'})).toBeDisabled();
    expect(await shell.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    // Editing keeps the profile's identity and replaces it in place.
    await environments.locator('.environment-row',{hasText:'Acme Pumps'}).getByRole('button',{name:'Edit'}).click();
    await expect(environments.locator('#profile-form-title')).toHaveText('Edit DEV · Acme Pumps');
    await expect(environments.locator('[name=baseUrl]')).toHaveValue('https://acme.example');
    await expect(environments.locator('[name=kind]')).toHaveValue('DEV');
    await environments.locator('[name=name]').fill('Acme Pumps UAT');
    await environments.locator('[name=kind]').selectOption('TEST');
    await environments.getByRole('button',{name:'Save changes'}).click();
    await expect(environments.locator('#status')).toHaveText('Updated TEST · Acme Pumps UAT.');
    await expect(environments.locator('.environment-row')).toHaveCount(3);
    expect(await shell.evaluate(()=>(globalThis as any).savedSettings.environmentProfiles.find((p:any)=>p.id==='acme'))).toMatchObject({name:'Acme Pumps UAT',kind:'TEST',baseUrl:'https://acme.example',pinned:0});
    await expect(environments.locator('#profile-form-title')).toHaveText('Add environment');
    await expect(environments.getByRole('button',{name:'Cancel'})).toBeHidden();
    await environments.getByText('Import or export').click();
    await environments.getByLabel('Environment configuration JSON').fill(JSON.stringify({version:1,profiles:[
      {id:'northwind',name:'Northwind Fire Group',baseUrl:'https://northwind.example',tenant:'Live',kind:'PROD',color:'#a00'},
      {id:'globex',name:'Globex',baseUrl:'https://globex.example',kind:'TEST',color:'#0aa'}]}));
    await environments.getByRole('button',{name:'Import'}).click();
    await expect(environments.locator('#status')).toHaveText('Imported 1 new and 1 updated; 2 other environments unchanged.');
    await expect(environments.locator('.environment-row')).toHaveCount(4);
    expect(await shell.evaluate(()=>(globalThis as any).savedSettings.environmentProfiles.map((p:any)=>p.id+':'+p.name))).toEqual(['fixture:Fixture TEST','northwind:Northwind Fire Group','acme:Acme Pumps UAT','globex:Globex']);
    // The import has no pins, so the saved ones stay.
    expect(await shell.evaluate(()=>(globalThis as any).savedSettings.environmentProfiles.map((p:any)=>p.pinned))).toEqual([undefined,1,0,undefined]);
    expect(await shell.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    // Upgrade Test: the compiled panel reads the fictional site map from the page by itself and lists its workspaces.
    await shell.getByRole('button',{name:'Upgrade Test',exact:true}).click();
    const upgrade=shell.locator('[data-feature=upgrade]');
    await expect(upgrade.locator('#ut-site')).toHaveText('erp.example · 4 screens in 2 workspaces · from the open page');
    await expect(upgrade.locator('#ut-skipped')).toHaveText('1 entry without a usable Screen ID was skipped.');
    await expect(upgrade.locator('.ut-workspace')).toHaveText(['Sales Orders2','Receivables2','Not in a workspace1']);
    await expect(upgrade.getByRole('button',{name:'Start',exact:true})).toBeDisabled();
    await upgrade.getByRole('button',{name:'Select all',exact:true}).click();
    await expect(upgrade.locator('#ut-summary')).toHaveText('2 workspaces · 3 screens · at least 1 min');
    await expect(upgrade.getByLabel('Not in a workspace')).not.toBeChecked();
    // The one entry whose address opens the Generic Inquiry page is offered as a pick of its own.
    await expect(upgrade.locator('#ut-inquiries-row')).toHaveText('All generic inquiries1');
    await upgrade.getByLabel('All generic inquiries').check();
    await expect(upgrade.locator('#ut-summary')).toHaveText('2 workspaces · generic inquiries · 3 screens · at least 1 min');
    // The entry the site map points at the report form is offered as All reports.
    await expect(upgrade.locator('#ut-reports-row')).toHaveText('All reports1');
    // A Screen ID prefix adds matching screens from anywhere in the site map, here the one in no workspace.
    await upgrade.getByLabel('Or every screen whose Screen ID starts with').fill('gl, ab');
    await expect(upgrade.locator('#ut-prefix-note')).toHaveText('GL 1 · AB 1');
    await expect(upgrade.locator('#ut-summary')).toHaveText('2 workspaces · generic inquiries · prefixes GL, AB · 4 screens · at least 1 min');
    expect(await shell.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    await shell.screenshot({path:'test-results/toolkit-upgrade-fixture.png',fullPage:true});
    // Start asks for network monitoring and this site's origin only. The fixture has no tab to open, so the run stops there.
    await upgrade.getByRole('button',{name:'Start',exact:true}).click();
    await expect(upgrade.locator('#ut-status')).toHaveText('The test tab could not be opened.');
    expect(await shell.evaluate(()=>(globalThis as any).permissionRequests.at(-1))).toEqual({permissions:['webRequest'],origins:['https://erp.example/*']});
    expect(await shell.evaluate(()=>(globalThis as any).openedUrls.at(-1))).toBe('about:blank');
    await expect(upgrade.getByRole('button',{name:'Resume (4 left)',exact:true})).toBeVisible();
    await expect(upgrade.getByRole('button',{name:'Copy for AI',exact:true})).toBeDisabled();
    // Customizations: the compiled panel reads a fictional package through the browser's own File, slice and inflate.
    const requests:string[]=[];shell.on('request',request=>requests.push(request.url()));
    await shell.getByRole('button',{name:'Customizations',exact:true}).click();
    const customizations=shell.locator('[data-feature=customizations]');
    const projectXml=readFileSync('test/fixtures/project.xml');
    const packageZip=Buffer.from(zipSync({'project.xml':new Uint8Array(projectXml),'Bin/Fictional.Loyalty.dll':strToU8('SECRET-COMPILED-CODE')}));
    await customizations.locator('#cz-file').setInputFiles({name:'Fictional[26.100][1.0].zip',mimeType:'application/zip',buffer:packageZip});
    await expect(customizations.locator('#cz-name')).toHaveText('Fictional[26.100][1.0].zip');
    await expect(customizations.locator('#cz-counts')).toContainText('4 Classic pages · 5 Modern UI screens · 3 workflow items');
    await expect(customizations.locator('.cz-group')).toHaveCount(16);
    // Compiled code is called out in bold red under the counts, naming the file.
    const compiledNote=customizations.locator('#cz-compiled');
    await expect(compiledNote).toHaveText(/^This package contains compiled code: Bin.Fictional\.Loyalty\.dll\.Compiled code cannot be read from the package\./);
    expect(await compiledNote.evaluate(node=>{const style=getComputedStyle(node);return [style.color,style.fontWeight];})).toEqual(['rgb(174, 24, 0)','700']);
    // The Classic and Modern UI comparison is first and already open, listing what is on one side only.
    const coverage=customizations.locator('#cz-coverage');
    await expect(coverage.locator('summary').first()).toHaveText('Classic and Modern UI3 on one side only');
    await expect(coverage.locator('.cz-entry .cz-head')).toHaveText(['Classic only2 pages','Modern UI only1 screen','In both3 screens']);
    await coverage.locator('details.cz-entry',{hasText:'Classic only'}).locator('summary').click();
    await expect(coverage.getByText('~/pages/ar/ar301000.aspx',{exact:true})).toBeVisible();
    await expect(customizations.locator('#cz-other')).toHaveText('Also contains: BpEvent × 1, SharedFilter × 1');
    await customizations.locator('.cz-group',{hasText:'Data access classes'}).locator('summary').first().click();
    await expect(customizations.getByText('PX.Objects.SO.SOOrder',{exact:true})).toBeVisible();
    // A workflow entry opens to what is new or modified on the screen, each action with its type, and no unchanged system part.
    const workflows=customizations.locator('.cz-group',{hasText:'Workflows and automation'});
    await workflows.locator('summary').first().click();
    const workflowEntry=workflows.locator('details.cz-entry',{hasText:'3 new actions, 1 modified action, 1 field, 1 new workflow, 1 modified workflow, 1 modified action category'});
    await workflowEntry.locator('summary').click();
    await expect(workflowEntry.locator('li')).toHaveText(["Action: loyaltyHistory “Loyalty History” — Navigation: Side panel, ZZ401000 (new)","Action: printLoyaltyStatement “Print Loyalty Statement” — Run report, ZZ641000, New Tab (new)","Action: findTiers “Find Tiers” — Navigation: Search records, ZZ301000, Pop-Up Window (new)","Action: putOnHold — Graph Action (modified, inactive)","Field: UsrLoyaltyTier (PX.Objects.SO.SOOrder) “Loyalty Tier”","Workflow: LY “Loyalty Order” (new)","Workflow: SO “Sales Order” (modified)","Workflow SO: state H, action loyaltyHistory (new)","Workflow SO: state H, field UsrLoyaltyTier (PX.Objects.SO.SOOrder) (new)","Workflow SO: transition H → N on Release (modified)","Workflow SO: state N, on entering sets field UsrLoyaltyPoints (new)","Workflow SO: StateWidget (new)","Not listed: 1 unchanged system action, 1 unchanged system workflow"]);
    expect(await shell.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    // Action, field and workflow names take their own colours from the style sheet, and a colour saved in Options replaces one.
    const colorOf=(selector:string)=>workflowEntry.locator(selector).first().evaluate(node=>getComputedStyle(node).color);
    expect([await colorOf('.cz-action'),await colorOf('.cz-field'),await colorOf('.cz-workflow')]).toEqual(['rgb(168, 74, 0)','rgb(179, 38, 30)','rgb(27, 110, 60)']);
    await shell.evaluate(()=>document.documentElement.style.setProperty('--cz-field','#0055ff'));
    expect(await colorOf('.cz-field')).toBe('rgb(0, 85, 255)');
    await shell.evaluate(()=>document.documentElement.style.removeProperty('--cz-field'));
    expect(await customizations.evaluate(node=>node.textContent!.includes('SECRET'))).toBe(false);
    expect(await shell.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    await shell.screenshot({path:'test-results/toolkit-customizations-fixture.png',fullPage:true});
    // UAT document: the compiled panel saves a Word file built in the page, with the tests and the compiled code warning.
    const saving=shell.waitForEvent('download');
    await customizations.getByRole('button',{name:'UAT document',exact:true}).click();
    const saved=await saving;
    expect(saved.suggestedFilename()).toBe('Fictional[26.100][1.0] UAT.docx');
    const word=unzipSync(new Uint8Array(readFileSync(await saved.path())));
    const wordBody=strFromU8(word['word/document.xml']);
    expect(Object.keys(word)).toContain('word/styles.xml');
    expect(wordBody).toContain('Compiled code must be documented and tested separately');
    expect(wordBody).toContain('Print Loyalty Statement');
    expect(wordBody.includes('SECRET')).toBe(false);
    await expect(customizations.locator('#cz-status')).toContainText('Saved Fictional[26.100][1.0] UAT.docx');
    // A dropped loose project.xml gives the same inventory, and a file dropped elsewhere on the panel is not opened.
    await customizations.getByRole('button',{name:'Clear',exact:true}).click();
    await expect(customizations.locator('#cz-result')).toBeHidden();
    const dropped=await shell.evaluateHandle(xml=>{const transfer=new DataTransfer();transfer.items.add(new File([xml],'project.xml',{type:'text/xml'}));return transfer;},projectXml.toString('utf8'));
    expect(await shell.locator('main > header').evaluate((node,transfer)=>{const event=new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer as DataTransfer});node.dispatchEvent(event);return event.defaultPrevented;},dropped)).toBe(true);
    await expect(customizations.locator('#cz-result')).toBeHidden();
    await customizations.dispatchEvent('drop',{dataTransfer:dropped});
    await expect(customizations.locator('#cz-name')).toHaveText('project.xml');
    await expect(customizations.locator('.cz-group')).toHaveCount(16);
    // Clicking Test N screens switches to Upgrade Test and prefills its Screen IDs.
    await customizations.locator('#cz-test-upgrade').click();
    await expect(shell.locator('[data-feature=upgrade]')).toBeVisible();
    await expect(shell.locator('#ut-prefix')).toHaveValue(/SO301000/);
    await shell.getByRole('button',{name:'Customizations',exact:true}).click();
    // Nothing was requested while the package was read.
    expect(requests).toEqual([]);
    // At 360 px the tab bar wraps to a second row, so all five tabs are in view without scrolling it.
    expect(await shell.locator('nav').evaluate(nav=>nav.scrollWidth<=nav.clientWidth&&[...nav.children].every(tab=>{const box=tab.getBoundingClientRect();return box.left>=0&&box.right<=window.innerWidth;}))).toBe(true);
    await shell.screenshot({path:'test-results/toolkit-customizations-dropped.png',fullPage:true});
    expect(shellErrors).toEqual([]);
    await shell.screenshot({path:'test-results/toolkit-panel-fixture.png',fullPage:true});
    await shell.close();
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
