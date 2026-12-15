// Pieces are drawn in the rig's joint space, independent of the selected action.
(() => {
  const {register,get}=window.AgentBotPetBehavior;
  const navy='#0b203c',ice='#69fcff';
  const hat=(key,draw)=>register('hat',key,{draw});
  hat('plain',()=>{});
  hat('yuletide',function(p) {
    const tip = 167 + Math.sin(p.clock * 3) * 5;
    this.path([[37,40],[47,-12,94,-31,138,-11],[158,-2,tip,18,tip,30],[141,9],[135,39]],navy,4,'#be2942');
    this.path([[46,30],[66,-14,106,-16,134,-9],[115,-6,95,-4,90,29]],null,0,'#ef4553');
    this.box(29,27,120,24,12,'#fff7e3',navy,4);
    this.dot(tip,30,15,15,'#fff7e3',navy,4);
    this.dot(57,36,11,5,'#147353'); this.dot(48,41,6,6,'#e93142');
  });
  hat('spy',function() {
    this.box(53,-10,94,48,19,'#233858',navy,4);
    this.box(50,16,100,12,2,'#e7415e',navy,2);
    this.box(22,27,156,13,6,'#32476b',navy,4);
  });
  function equipment(p,yaw) {
    if (p.outfit==='diver') {
      this.path([[152,103],[180,104,180,75],[180,30]],navy,12);
      this.path([[152,103],[180,104,180,75],[180,30]],'#ff9532',7);
      this.box(172,20,16,13,4,'#ffdb52',navy,3);
      this.box(52+yaw*12,65,98,43,17,'#10dced55',navy,6);
      this.box(52+yaw*12,65,98,43,17,null,'#37faff',2);
      this.path([[68+yaw*12,85],[77+yaw*12,74]],'white',4);
      for (let i=0;i<3;i++) {
        const k=(p.clock+i/3)%1;
        this.dot(180+Math.sin(7*k)*6,17-56*k,6-3*k,6-3*k,'#89deff66',ice,1.7);
      }
    } else if (p.outfit==='player') {
      this.path([[41,58],[94,38,158,58]],navy,19);
      this.path([[41,58],[94,38,158,58]],'#ff594b',14);
      this.path([[65,50],[74,49]],'white',5);
    } else if (p.outfit==='builder' || p.outfit==='climber') {
      const cap=p.outfit==='builder'?'#ffb82c':'#ff683b';
      this.path([[37,49],[41,-28,159,-28,163,49]],navy,4,cap);
      this.box(29,37,142,15,7,cap,navy,4);
      this.box(88,-7,24,44,6,cap,navy,3);
      if (p.outfit==='climber') {
        this.dot(102+yaw*27,31,16,16,ice,navy,6);
        this.glow(102+yaw*27,31,31,ice,.8);
      }
    }
  }
  for (const key of ['diver','player','builder','climber']) hat(key,equipment);
  hat('wizard',function() {
    this.path([[42,36],[72,8],[98,-48],[142,-12],[119,-11],[149,36]],navy,4,'#7951c7');
    this.box(28,29,145,18,9,'#54379f',navy,4);
    this.dot(142,-12,7,7,'#ffba43',navy,2);
    this.path([[88,4],[105,21],[100,-2],[81,18],[111,8]],'#ffdb56',4);
  });
  hat('explorer',function() {
    this.box(52,-6,96,51,18,'#efb553',navy,4);
    this.box(48,16,104,18,3,'#86442d',navy,3);
    this.box(22,31,156,13,6,'#ffd977',navy,4);
  });
  hat('pilot',function(p,yaw) {
    this.path([[40,36],[100,20,160,36]],navy,19);
    for (const d of [-1,1]) {
      const x=100+yaw*13+d*25;
      this.dot(x,29,23,19,'#1579ac','#ffb94f',6);
      this.path([[x-9,30],[x+1,20]],ice,5);
    }
  });
  hat('leaf',function(p) {
    const x=100+8*Math.sin(p.clock*4);
    this.path([[100,27],[x,-11]],'#146e59',7);
    this.path([[x,0],[x-42,-1,x-35,-32],[x,-34,x,0]],navy,3,'#6dee71');
    this.path([[x,-6],[x+4,-45,x+40,-42],[x+44,-6,x,-6]],navy,3,'#9cfc71');
  });
  hat('chef',function() {
    this.box(63,-15,74,57,8,'white',navy,4);
    for (const [x,y] of [[67,0],[133,0],[100,-15]]) this.dot(x,y,29,24,'white',navy,4);
    this.box(79,-10,42,30,5,'white');
    this.box(56,29,88,13,6,'#ff755d',navy,4);
  });
  const body=(key,draw)=>register('body',key,{draw});
  body('padded',function(){
    this.box(73,143,54,39,12,'#da5838',navy,3);
    for(const y of [155,165,175])this.path([[77,y],[123,y]],'#9d3734',2);
    this.box(96,146,7,35,2,'#ffcc8a');
    this.box(70,138,60,14,7,'#fff5d7',navy,2);
  });
  body('field',function() {
    this.box(76,145,48,32,8,'#188c73',navy,3);
    this.path([[80,174],[120,145]],'#ffce61',7);
    this.box(107,159,18,14,3,'#ffb94f',navy,2);
  });
  body('berry',function(p) {
    this.path([[83,148],[58,167+Math.sin(p.clock*7)*9],[49,156],[81,141]],navy,3,'#fc5382');
    this.box(69,141,62,19,9,'#ff699d',navy,4);
  });
  body('copper',function() {
    this.box(78,145,44,33,7,'#f98625',navy,3);
    for(const x of [87,113]) this.dot(x,154,5,5,'#ffeb71');
    this.box(90,162,20,10,4,'#ffe05d');
  });
  body('steel',function() {
    this.box(77,144,46,32,9,'#41649e',navy,3);
    this.dot(100,160,11,11,ice,navy,3);
    this.glow(100,160,19,ice,.7);
  });
  const food=(key,draw)=>register('food',key,{draw});
  food('apple',function() {
    this.path([[0,-14],[4,-34]],navy,6);
    this.path([[2,-23],[9,-42,25,-34],[18,-18,2,-23]],navy,2,'#64ed50');
    this.path([[0,-19],[-44,-38,-31,26,-9,24],[0,21],[29,38,44,-36,0,-19]],navy,4,'#ff424f');
    this.dot(-13,-7,4,7,'#ffdcbe');
  });
  food('cookie',function() {
    this.dot(0,0,27,27,'#f7b955',navy,4);
    for (const [x,y] of [[-9,-13],[9,-6],[-11,5],[6,15]]) this.dot(x,y,5,5,'#7c382b');
  });
  food('donut',function() {
    this.dot(0,0,19,19,null,navy,22);
    this.dot(0,0,19,19,null,'#fc729f',16);
    for(const i of [0,2,4]) this.dot(19*Math.cos(i),19*Math.sin(i),4,3,'#fff58f');
  });
  food('rice',function() {
    this.path([[-24,1],[-5,-48,8,-33,26,6],[37,29,0,24,-22,21],[-31,18,-24,1]],navy,4,'white');
    this.box(-11,0,22,24,3,'#175a4c');this.dot(0,-10,6,6,'#ff4643');
  });
  food('melon',function() {
    this.path([[-30,-13],[0,54,30,-13],[-30,-13]],'#249453',6,'#ff5b62');
    for (const x of [-11,0,11]) this.dot(x,x?0:9,2,4,navy);
  });
  window.AgentBotPetSnack=function(p) {
    const c=this.ctx,lift=Math.sin(Math.PI*p.beat),scale=1-.56*p.bite;
    c.save();c.translate(144-37*lift,158-36*lift);c.scale(scale,scale);
    get('food',p.food).draw.call(this);this.glove(15,20,1,false);c.restore();
    if (p.beat>.47) {
      const u=(p.beat-.47)*1.89;
      for (const d of [-1,1]) this.dot(110+d*25*u,130+u*u*48,2.6,2.6,'#ffba44');
    }
  };
})();
