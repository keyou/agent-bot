import { beforeEach, describe, expect, test, vi } from 'vitest';
vi.mock('../../web/client/WorkspaceClient.js', () => ({workspaceClient:{capabilityIssue:()=>undefined,resource:url=>url}}));
import { ComposerCommands, composerCommands, composerTrigger, promptSkills, validSkill, hasInlineSkill, inlineSkillText } from '../../assets/workspace-composer.js';

beforeEach(() => { vi.stubGlobal('localStorage',{getItem:()=>null,setItem:vi.fn()}); });
describe('composer triggers', () => {
  test.each(['/','  /mod','$','使用 $测试','Use $review-code','@','使用 @测试','Use @review-code'])('opens candidates for %s', text => {
    expect(composerTrigger(text,text.length)).toMatchObject({kind:text.trimStart().startsWith('/')?'commands':'skills'});
  });
  test.each(['cost $100','https://example.test/path','normal /model','`$review','``code $review','```js\n$review','~~~js\n$review','price\\$review',
    'name@review','name@review.test','https://example.test/@review','`@review','``code @review','```js\n@review','~~~js\n@review','\\@review','@@review','@100'])
    ('does not open candidates inside literals or ordinary text: %s', text => {
      expect(composerTrigger(text,text.length)).toBeUndefined();
    });
  test('supports a closed code block followed by a skill, and ignores a selection', () => {
    const text='```js\nvalue\n```\n$review';
    expect(composerTrigger(text,text.length)).toMatchObject({kind:'skills',query:'review'});
    expect(composerTrigger('$review',0,7)).toBeUndefined();
  });
});
describe('inline skill references', () => {
  const skill={name:'review',path:'/skills/review/SKILL.md'},items=[{id:'skill',skill}];
  test.each(['$','@'])('recognizes %s references without changing their spelling on restore', sigil => {
    const text='使用 '+sigil+'review 检查';
    expect(composerTrigger(text,7)).toEqual({kind:'skills',query:'rev',sigil,start:3,end:7});
    expect(hasInlineSkill(text,skill)).toBe(true);
    expect(inlineSkillText(text,items)).toBe(text);
    expect(inlineSkillText(sigil+'review',[...items,...items])).toBe(sigil+'review');
    expect(hasInlineSkill(sigil+'reviewer',skill)).toBe(false);
    expect(hasInlineSkill('`'+sigil+'review`',skill)).toBe(false);
    expect(hasInlineSkill('```\n'+sigil+'review\n```',skill)).toBe(false);
    expect(hasInlineSkill('\\'+sigil+'review',skill)).toBe(false);
    expect(hasInlineSkill('```\ncode\n```\n'+sigil+'review',skill)).toBe(true);
  });
  test('does not turn an email into a selected skill or duplicate mixed-sigil references', () => {
    expect(hasInlineSkill('user@review',skill)).toBe(false);
    expect(hasInlineSkill('user@review.test',skill)).toBe(false);
    expect(inlineSkillText('@review $review',items)).toBe('@review $review');
    expect(inlineSkillText('Old draft',items)).toBe('$review Old draft');
  });
  test.each(['$','@'])('keeps the %s sigil when picking a skill in the middle of text', sigil => {
    const input={value:'使用 '+sigil+'rev 检查',selectionStart:7,selectionEnd:7,maxLength:24_000,dispatchEvent:vi.fn(),focus:vi.fn(),
      setRangeText(value,start,end) { this.value=this.value.slice(0,start)+value+this.value.slice(end); this.selectionStart=this.selectionEnd=start+value.length; }};
    const session={storageBase:'test',task:{id:'task-a'},input,images:()=>[],annotationTask:()=> 'task-a',addDraftAttachments:vi.fn()};
    const picker=new ComposerCommands(session); picker.trigger=composerTrigger(input.value,7); picker.choices=[{skill}]; picker.close=vi.fn();
    picker.pick(0);
    expect(input.value).toBe('使用 '+sigil+'review 检查');
    expect(input.selectionStart).toBe(10);
    expect(session.addDraftAttachments).toHaveBeenCalledExactlyOnceWith('task-a',[{skill}]);
    expect(input.dispatchEvent).toHaveBeenCalledOnce();
  });
});
describe('skill file previews', () => {
  const setup = () => {
    const session={storageBase:'test',task:{id:'task-a',agent:'codex'},
      fetch:vi.fn(),app:{openChatFile:vi.fn()},setChatError:vi.fn()};
    const picker=new ComposerCommands(session); picker.close=vi.fn();
    return {session,picker};
  };
  test.each(['C:\\Users\\Admin\\.agents\\skills\\review\\SKILL.md','C:/Users/Admin/.agents/skills/测试 #1/SKILL.md','/home/user/.agents/skills/review/SKILL.md'])
    ('opens the validated local skill path rather than its signed preview URL: %s', async path => {
      const {session,picker}=setup(),skill={name:'review',path};
      session.fetch.mockResolvedValue({url:'http://127.0.0.1:1423/preview/test?path='+encodeURIComponent(path)});
      await picker.preview(skill);
      expect(session.fetch).toHaveBeenCalledWith('/skills',{params:{task:'task-a',entry:path}});
      expect(session.app.openChatFile).toHaveBeenCalledExactlyOnceWith(path,'file');
      expect(picker.close).toHaveBeenCalledOnce();
      expect(session.setChatError).not.toHaveBeenCalled();
    });
  test('keeps a rejected skill preview closed and displays the validation error', async () => {
    const {session,picker}=setup();
    session.fetch.mockRejectedValue(new Error('技能文件已不可用。'));
    await picker.preview({name:'review',path:'/skills/review/SKILL.md'});
    expect(session.app.openChatFile).not.toHaveBeenCalled();
    expect(picker.close).not.toHaveBeenCalled();
    expect(session.setChatError).toHaveBeenCalledWith('技能文件已不可用。');
  });
  test('does not open a stale preview after switching tasks', async () => {
    const {session,picker}=setup(); let resolve;
    session.fetch.mockImplementation(()=>new Promise(done=>{resolve=done;}));
    const pending=picker.preview({name:'review',path:'/skills/review/SKILL.md'});
    session.task={id:'task-b',agent:'codex'};
    resolve({url:'http://127.0.0.1:1423/preview/test?path=%2Fskills%2Freview%2FSKILL.md'});
    await pending;
    expect(session.app.openChatFile).not.toHaveBeenCalled();
    expect(picker.close).not.toHaveBeenCalled();
    expect(session.setChatError).not.toHaveBeenCalled();
  });
  test('does not request a skill preview without an Agent context', async () => {
    const {session,picker}=setup(); session.task=undefined;
    await picker.preview({name:'review',path:'/skills/review/SKILL.md'});
    expect(session.fetch).not.toHaveBeenCalled();
    expect(session.app.openChatFile).not.toHaveBeenCalled();
  });
});
describe('composer commands', () => {
  test('offers exactly the approved eight commands', () => {
    expect(composerCommands.map(item=>item[0])).toEqual(['skills','model','thinking','permissions','new','fork','queue','help']);
  });
  test('preserves structured references independently of text', () => {
    const skill={name:'review',path:'/skills/review/SKILL.md'};
    expect(validSkill(skill)).toBeTruthy();
    expect(validSkill({...skill,path:'bad\npath'})).toBeFalsy();
    expect(promptSkills([{id:'1',skill},{id:'2',file:{name:'x.txt'}}])).toEqual([skill]);
  });
  test.each(['model','thinking','permissions','new','fork','skills','help'])('consumes /%s without sending the remaining draft', command => {
    const session={input:{value:'/'+command+' remaining',dispatchEvent:vi.fn(),setAttribute(){},removeAttribute(){}},storageBase:'test'};
    const picker=new ComposerCommands(session); picker.execute=vi.fn();
    expect(picker.beforeSubmit()).toBe(true);
    expect(picker.execute).toHaveBeenCalledWith(command);
    expect(session.input.value).toBe('remaining');
  });
  test('leaves /queue for the existing send pipeline', () => {
    const picker=new ComposerCommands({input:{value:'/queue later'},storageBase:'test'});
    expect(picker.beforeSubmit()).toBe(false);
  });
  test('IME confirmation never chooses a candidate', () => {
    const picker=new ComposerCommands({storageBase:'test'}); picker.popup={hidden:false}; picker.mode='skills'; picker.pick=vi.fn();
    for (const event of [{key:'Enter',isComposing:true},{key:'Enter',keyCode:229}]) expect(picker.keydown(event)).toBe(false);
    expect(picker.pick).not.toHaveBeenCalled();
  });
  test('ignores late skill lists after switching Agent or project', async () => {
    let resolve;
    const session={storageBase:'test',fetch:vi.fn(()=>new Promise(done=>{resolve=done;})),updateComposer:vi.fn()};
    const picker=new ComposerCommands(session); picker.render=vi.fn();
    picker.context=()=>({key:'old',params:{agent:'a',directory:'/old'}});
    picker.load();
    picker.context=()=>({key:'new',params:{agent:'b',directory:'/new'}});
    resolve({skills:[],errors:[]});
    await vi.waitFor(()=>expect(picker.catalogs.get('old').loading).toBe(false));
    expect(session.updateComposer).not.toHaveBeenCalled();
    expect(session.fetch).toHaveBeenCalledWith('/skills',expect.objectContaining({params:{agent:'a',directory:'/old',refresh:undefined}}));
  });
  test('clears an unknown-command notice when the draft changes', () => {
    const session={storageBase:'test',input:{value:'different',setAttribute(){},removeAttribute(){}},setChatError:vi.fn()};
    const picker=new ComposerCommands(session); picker.unknownText='/unknown'; picker.update();
    expect(session.setChatError).toHaveBeenCalledWith('');
    expect(picker.unknownText).toBeUndefined();
  });
  test.each([{}, {ctrlKey:true}, {metaKey:true}, {altKey:true}])('Enter chooses a candidate rather than submitting with %j', modifiers => {
    const picker=new ComposerCommands({storageBase:'test'}); picker.popup={hidden:false}; picker.mode='skills'; picker.index=2; picker.pick=vi.fn();
    const event={key:'Enter',preventDefault:vi.fn(),...modifiers};
    expect(picker.keydown(event)).toBe(true); expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(picker.pick).toHaveBeenCalledWith(2);
  });
});
