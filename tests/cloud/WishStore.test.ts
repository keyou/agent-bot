import { expect, test } from "vitest";
import sharp from "sharp";
import { CloudStore } from "../../src/cloud/CloudStore.js";

test("public comments are anonymous, paginated and follow their wish through moderation", async () => {
  const store = new CloudStore(":memory:");
  try {
    const { wishes } = store;
    const owner = store.account("https://issuer.test","owner","Owner").id;
    const reader = store.account("https://issuer.test","reader","Private reader").id;
    const create = {op:"create" as const,title:"一个愿望",body:"",images:[]};
    const {id} = await wishes.request(create,owner) as {id:string};
    const target = await wishes.request(create,reader) as {id:string};
    const comment = {op:"comment" as const,id,body:"我也想要",images:[]};
    await expect(wishes.request(comment)).rejects.toMatchObject({status:403});
    await expect(wishes.request({...comment,body:" "},reader)).rejects.toMatchObject({status:400});
    const img = await sharp({create:{width:16,height:16,channels:3,background:"blue"}}).jpeg().toBuffer();
    const posted = await wishes.request({...comment,images:["data:image/jpeg;base64,"+img.toString("base64")]},reader) as {items:{id:string}[]};
    const image = {op:"image" as const,id,commentId:posted.items[0]!.id,position:0};
    expect(await wishes.request(image)).toMatchObject({image:expect.stringMatching(/^data:image\/jpeg/)});
    await expect(wishes.request({...image,id:target.id})).rejects.toMatchObject({status:404});
    const detail = await wishes.request({op:"detail",id});
    expect(detail).toMatchObject({item:{replyCount:0,commentCount:1},comments:{total:1,items:[{body:"我也想要"}]}});
    for (const identifier of [reader,owner,"Private reader"]) expect(JSON.stringify(detail)).not.toContain(identifier);
    expect(await wishes.request({op:"unread"},owner)).toEqual({hasUnread:false});
    await wishes.request({op:"complete",id},owner);
    for (let i=0;i<10;i++) await wishes.request(comment,owner);
    expect(await wishes.request({op:"comments",id,offset:10})).toMatchObject({total:11,items:[{body:"我也想要"}]});
    wishes.moderate(id,{op:"visibility",hidden:true},"admin");
    for (const req of [image,comment,{op:"comments" as const,id,offset:0}])
      await expect(wishes.request(req,reader)).rejects.toMatchObject({status:404});
    wishes.moderate(id,{op:"visibility",hidden:false},"admin");
    wishes.moderate(id,{op:"merge",target:target.id},"admin");
    expect(await wishes.request({...image,id:target.id})).toMatchObject({image:expect.any(String)});
    expect(await wishes.request({op:"detail",id:target.id})).toMatchObject({item:{commentCount:11}});
  } finally { store.close(); }
});

test("only the author can fulfill a visible wish, preserving votes, replies and completion time", async () => {
  const store = new CloudStore(":memory:");
  try {
    const { wishes } = store;
    const owner = store.account("https://issuer.test","owner","owner").id;
    const other = store.account("https://issuer.test","other","other").id;
    const { id } = await wishes.request({op:"create",title:"分屏",body:"",images:[]},owner) as {id:string};
    const complete = {op:"complete" as const,id};
    const list = {op:"list" as const,tab:"open" as const,search:"",offset:0,sort:"hot" as const};
    await expect(wishes.request(complete)).rejects.toMatchObject({status:403});
    await expect(wishes.request(complete,other)).rejects.toMatchObject({status:403});
    wishes.moderate(id,{op:"visibility",hidden:true},"admin");
    await expect(wishes.request(complete,owner)).rejects.toMatchObject({status:404});
    wishes.moderate(id,{op:"visibility",hidden:false},"admin");
    await wishes.request({op:"vote",id,value:1},other);
    wishes.moderate(id,{op:"update",stage:"making",version:"",reply:"快好了"},"admin");
    await wishes.request({op:"detail",id},owner);
    expect(await wishes.request(complete,owner)).toEqual({hasUnread:false});
    expect(await wishes.request(list)).toMatchObject({total:0,completed:1});
    const done = await wishes.request({...list,tab:"done"}) as {items:{completed:number}[]};
    expect(done.items).toMatchObject([{id,stage:"done",completed:expect.any(Number),up:1,latest:"快好了"}]);
    wishes.moderate(id,{op:"update",stage:"done",version:"v2",reply:""},"admin");
    expect(await wishes.request(complete,owner)).toEqual({hasUnread:true});
    expect(await wishes.request({...list,tab:"mine"},owner)).toMatchObject({
      items:[{id,stage:"done",completed:done.items[0].completed,version:"v2",unread:1}]
    });
  } finally { store.close(); }
});

test("wishes stay anonymous, votes are unique and only reading the owner's detail clears updates", async () => {
  const store = new CloudStore(":memory:");
  try {
    const { wishes }=store;
    const owner=store.account("https://issuer.test","owner","private-name").id;
    const voter=store.account("https://issuer.test","voter","private-voter").id;
    const create={op:"create" as const,title:"分屏",body:"hello",images:[]};
    const list={op:"list" as const,tab:"open" as const,search:"分屏",offset:0,sort:"hot" as const};
    await expect(wishes.request(create)).rejects.toMatchObject({status:403});
    const {id}=await wishes.request(create,owner) as {id:string};
    const detail={op:"detail" as const,id};
    const vote={op:"vote" as const,id,value:1 as const};
    await expect(wishes.request(vote,owner)).rejects.toMatchObject({status:403});
    await expect(wishes.request({...create,op:"edit",id},voter)).rejects.toMatchObject({status:403});
    await wishes.request(vote,voter);
    expect(await wishes.request(vote,voter)).toMatchObject({up:1,down:0});
    expect(await wishes.request({...vote,value:-1},voter)).toMatchObject({up:0,down:1});
    expect(await wishes.request({...vote,value:0},voter)).toMatchObject({up:0,down:0});
    expect(await wishes.request(vote,voter)).toMatchObject({up:1,down:0});
    const second=await wishes.request(create,owner) as {id:string};
    await wishes.request({...vote,id:second.id},voter);
    wishes.moderate(second.id,{op:"merge",target:id},"admin");
    expect(await wishes.request(list)).toMatchObject({total:1,items:[{up:1}]});
    for (const value of [await wishes.request(list),await wishes.request(detail)]) {
      expect(JSON.stringify(value)).not.toContain(owner);
      expect(JSON.stringify(value)).not.toContain("private-name");
    }
    wishes.moderate(id,{op:"update",stage:"done",version:"v1",reply:"done!"},"admin");
    await expect(wishes.request(vote,voter)).rejects.toMatchObject({status:403});
    await expect(wishes.request({op:"withdraw",id},owner)).rejects.toMatchObject({status:403});
    expect(await wishes.request(list)).toMatchObject({total:0,completed:1});
    expect(await wishes.request({...list,tab:"done"})).toMatchObject({items:[{version:"v1",latest:"done!"}]});
    expect(await wishes.request(detail,voter)).toMatchObject({hasUnread:false});
    expect(await wishes.request({...list,tab:"mine"},owner)).toMatchObject({hasUnread:true,items:[{unread:1}]});
    expect(await wishes.request(detail,owner)).toMatchObject({hasUnread:false,item:{replies:[{text:"done!"}]}});
    wishes.moderate(id,{op:"visibility",hidden:true},"admin");
    await expect(wishes.request(detail)).rejects.toMatchObject({status:404});
    wishes.moderate(id,{op:"visibility",hidden:false},"admin");
    wishes.moderate(id,{op:"update",stage:"fresh",version:"",reply:""},"admin");
    await wishes.request({op:"withdraw",id},owner);
    expect(await wishes.request(list)).toMatchObject({total:0,completed:0});
  } finally {store.close()}
});
