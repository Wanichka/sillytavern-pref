import test from 'node:test';
import assert from 'node:assert/strict';
import { recoverPost } from '../recovery.mjs';

const prose = ('A lighthouse came into view. '.repeat(5) + '\n').repeat(2);
const post = prose + '<infoblock>\n<user_stats><basic_info>A</basic_info><outfit>B</outfit></user_stats>\n' +
    '<general_stats><location>C</location><date>D</date><time>10:00</time></general_stats>\n</infoblock>';
function fixture(reasoning = post) {
    const extra = { model: 'gemini-test', reasoning_type: 'parsed', reasoning, reasoning_duration: 20, token_count: 70 };
    return { mes: '', swipe_id: 1, extra, swipes: ['keep', ''], swipe_info: [{extra:{}}, {extra:{...extra}}] };
}

for (const type of ['normal', 'swipe', 'regenerate']) test(type + ' restores only the active response once', () => {
    const m = fixture();
    assert.equal(recoverPost(m, type), true);
    assert.deepEqual(m.swipes, ['keep', post]);
    assert.equal(m.mes, post);
    assert.deepEqual(m.extra, {model:'gemini-test', token_count:70});
    assert.deepEqual(m.swipe_info[1].extra, m.extra);
    assert.equal(recoverPost(m, type), false);
});

test('reject mixed, partial or ambiguous text', () => {
    for (const raw of ['- Progression: ok\n'+post, 'Event Check: 1\n'+post, '<scene_prep>'+post,
        post.slice(0,-2),post.replace('</time>',''),post+post,post+' notes',post.slice(prose.length)]) {
        const m = fixture(raw);
        assert.equal(recoverPost(m, 'normal'), false);
    }
});

test('never overwrite content or native model reasoning', () => {
    for (const edit of [m=>m.mes=post, m=>m.mes='ok', m=>m.swipes[1]='ok', m=>m.extra.model='other',
        m=>m.extra.reasoning_type='model', m=>m.is_user=true, m=>m.is_system=true, m=>m.extra.display_text='ok']) {
        const m=fixture();
        edit(m);
        const before=structuredClone(m);
        assert.equal(recoverPost(m, 'normal'), false);
        assert.deepEqual(m,before);
    }
    for (const type of ['continue','impersonate','quiet','first_message']) assert.equal(recoverPost(fixture(),type),false);
});

test('SillyTavern hook respects settings, parser and message id',async()=>{
    const listeners = {};
    let paints=0;
    const ctx = {
        eventTypes:{MESSAGE_RECEIVED:'reply',APP_READY:'ready'},
        eventSource:{makeLast(){},makeFirst(k,f){listeners[k]=f;},on(){}},
        extensionSettings:{gemini_prefill:{recoverPosts:false}},
        powerUserSettings:{reasoning:{auto_parse:true,prefix:'<scene_prep>',suffix:'</scene_prep>'}},
        chat:[fixture(),fixture()], saveSettingsDebounced(){},updateMessageBlock(){paints++;},
    };
    globalThis.SillyTavern={getContext:()=>ctx};
    globalThis.document={readyState:'loading',getElementById:()=>null};
    await import('../index.js');
    listeners.reply(1,'normal');
    assert.equal(ctx.chat[1].mes,'');
    ctx.extensionSettings.gemini_prefill.recoverPosts=true;
    listeners.reply(0,'normal');
    assert.equal(ctx.chat[0].mes,'');
    ctx.powerUserSettings.reasoning.auto_parse=false;
    listeners.reply(1,'normal');
    assert.equal(ctx.chat[1].mes,'');
    ctx.powerUserSettings.reasoning.auto_parse=true;
    listeners.reply(1,'normal');
    assert.equal(ctx.chat[1].mes,post);
    assert.equal(paints,1);
    ctx.chat=[{is_user:true, mes:'OOC: test'},fixture('OOC: OK')];
    listeners.reply(1,'normal');
    assert.equal(ctx.chat[1].mes,'OOC: OK');
    assert.equal(paints,2);
});

test('explicit OOC replies need no infoblock and preserve the active swipe', () => {
    for (const type of ['normal','swipe','regenerate']) {
        const raw = 'OOC: Ответ.\n\n1. Подробности про <char_stats>.';
        const m = fixture(raw);
        const prev = {is_user:true, mes:' оос: вопрос'};
        assert.equal(recoverPost(m,type,prev),true);
        assert.equal(m.mes,raw);
        assert.deepEqual(m.swipes,['keep',raw]);
        assert.equal(m.extra.reasoning,undefined);
        assert.equal(m.swipe_info[1].extra.reasoning,undefined);
        assert.equal(recoverPost(m,type,prev),false);
    }
});

test('reject unrelated, mixed, native and nonempty OOC messages', () => {
    const prev = {is_user:true,mes:'OOC: question'};
    for (const [user,raw,change] of [
        [undefined], [{...prev,is_system:true}], [{...prev,is_user:false}], [{...prev,mes:'ordinary OOC: mention'}],
        [prev,'OOC: '], [prev,'checklist\nOOC: answer'], [prev,'OOC: - **Event Check: x**'],
        [prev,'OOC: answer\n<scene_prep>'], [prev,'OOC: answer',m=>m.extra.reasoning_type='native'],
        [prev,'OOC: answer',m=>m.mes='visible']
    ]) {
        const m=fixture(raw ?? 'OOC: answer');
        change?.(m);
        const before=structuredClone(m);
        assert.equal(recoverPost(m,'normal',user),false);
        assert.deepEqual(m,before);
    }
});
