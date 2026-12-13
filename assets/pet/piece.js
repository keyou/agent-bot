// Draw at a constant footprint. Age changes the artwork, never its hit target.
(() => {
  const { min, max, sin, cos, abs } = Math;
  const titles = {
    grass: '小草甸',
    flowers: '花丛',
    plant: '果树',
    build: '林间木屋',
    magic: '星晶',
    bloom: '小花',
    mill: '风车',
    cart: '小汽车',
    tent: '小帐篷',
    bridge: '木桥',
    lantern: '萤火灯',
    swing: '秋千',
    snowman: '雪人',
    bed: '菜盆',
    rabbit: '白兔',
    deer: '小鹿',
    fir: '圣诞树',
    letter: '信笺',
    bouquet: '花束',
  };
  const title = (item) =>
    item.title || { tomato: '番茄', pumpkin: '南瓜', radish: '萝卜' }[item.crop] || titles[item.kind];
  function air(life) {
    const { weather = {}, sky } = life.state;
    const local = life.pet.world?.visibleSky ?? sky;
    const rain = local === 'rain';
    const snow = local === 'snow';
    return {
      rain,
      snow,
      sun: local === 'sun',
      harvesting: !!life.cue?.job?.plant,
      cold: snow || weather.degrees <= 2,
      hot: weather.feels >= 31,
      wind: min(1, (weather.wind || 0) / 35 + (rain ? 0.46 : 0.08)),
      night: weather.night,
      waiting: life.cue?.job?.animal,
    };
  }
  function state(item, weather, t) {
    if (!item.remaining) return '已收纳';
    if (item.art && item.type === 'plant') {
      const frame = window.KakaDrawing.stage(item)[0];
      return { root:'扎根', sprout:'萌芽', flower:'花期', fruit:'可采收', wilt:'枯萎', fall:'凋落' }[frame];
    }
    if (item.type === 'animal') {
      if (item.wear >= 0.62) return '熟睡';
      if (item.id && item.id === weather.waiting) return '等开饭';
      if (weather.rain) return '躲雨';
      if (
        weather.hot ||
        (weather.night && sin(t * 0.08) < -0.25) ||
        (item.wear > 0.18 && sin(t * 0.17) < 0.45)
      )
        return '打盹';
      return item.full ? '吃饱了' : weather.cold ? '取暖' : item.progress < 1 ? '幼年' : '散步';
    }
    if (item.type === 'plant')
      return item.wear > 0.48
        ? '枯萎中'
        : item.wear > 0.12
          ? '泛黄'
          : weather.cold
            ? '御寒'
            : weather.rain
              ? '喝水'
              : item.ready ? '可采收'
              : item.regrowing ? '再生中'
              : item.progress < 1
                ? '生长中'
                : '盛放';
    return item.wear > 0.65 ? '斑驳' : item.wear > 0.15 ? '渐旧' : '崭新';
  }
  function animal(a, kind, weather, phase, t, motion) {
    const deer = kind === 'deer',
      sleep = !motion?.walking && (phase === '熟睡' || phase === '打盹');
    const c = a.c,
      speed = motion?.walking && !sleep ? 1 : 0,
      step = t * 10;
    const coat = deer ? '#dc9257' : '#fff3dc',
      shade = deer ? '#9e5541' : '#d8bba0',
      ink = '#553741';
    a.oval(18, 31, 13, 2, '#4865844d');
    a.at(18, 30, 1, 1, () => {
      if (motion?.dir < 0) c.scale(-1, 1);
      const bob = sleep ? 1.5 + 0.5 * sin(t * 2) : speed * -2 * abs(sin(step)) + 0.35 * sin(t * 3);
      const foot = 2.6 * sin(step) * speed;
      if (!sleep)
        for (const x of [-8, 2]) {
          a.line(shade, 3, x, -6, x - foot, -0.8);
          a.line(coat, 3, x + 2, -6, x + 2 + foot, 0);
        }
      c.translate(0, bob);
      a.oval(-12, -8 + sin(t * 4), 3, 3, '#fff6e1');
      a.oval(-3, -7, 10, 6.6, shade);
      a.oval(-3, -8, 9.6, 6.4, coat);
      a.oval(-2, -5, 6, 3.5, '#fff5db');
      if (deer)
        for (const [x, y] of [
          [-9, -8],
          [-6, -11],
          [-4, -8],
        ])
          a.oval(x, y, 1, 1, '#ffefcc');
      c.translate(5, sleep ? -7 : weather.rain ? -10 : -13);
      if (motion?.eating) c.translate(1, 2 + 1.4 * sin(t * 14));
      if (weather.cold) {
        a.line('#ce4150', 4, -5, 3, -8, 9);
        a.line('#ff6267', 4, -5, 4, 4, 4);
      }
      for (const side of [-1, 1]) {
        a.at(side * 4, -3, 1, 1, () => {
          c.rotate(side * (sleep ? 1.22 : deer ? 0.92 : 0.22) + 0.1 * sin(t * 2 + side));
          const h = deer ? 3.8 : 5.8;
          a.oval(0, -h + 1, 2.6, h, shade);
          a.oval(0, -h + 0.7, 2.3, h - 0.25, coat);
          a.oval(0, -h, 1.15, h - 1.6, '#f5968b');
        });
        if (deer && !sleep) a.line('#90563b', 1.6, side * 2, -5, side * 2, -10, side * 4, -12, side * 4, -14);
      }
      a.oval(0, 0, 8, 6.8, shade);
      a.oval(0, -0.7, 7.8, 6.6, coat);
      a.oval(2, 2, 4, 3, '#fff6db');
      for (const x of [-1.7, 5]) {
        if (motion?.eating) a.line(ink, 1.2, x - 1, 0, x, -0.85, x + 1, 0);
        else if (sleep || cos(t * 1.7) > 0.994) a.line(ink, 1.2, x - 1, 0, x, 0.65, x + 1, 0);
        else a.oval(x, -0.6, 1, 1.5, ink);
      }
      a.oval(-4, 1.7, 1.45, 0.81, '#ef9983');
      a.oval(2, 1.4, 1.15, 0.85, deer ? ink : '#df8476');
    });
    if (sleep) {
      for (const [x, y, w] of [
        [6, 12, 3],
        [11, 7, 4],
      ]) {
        const h = y + sin(t * 1.6 + x) * 0.9;
        a.line(a.dark ? '#95d9ff' : '#4174aa', 1.35, x, h, x + w, h, x, h + w, x + w, h + w);
      }
    } else if (weather.rain) {
      a.line('#51936a', 1.5, 8, 20, 11, 7, 18, 4);
      a.poly('#428e69', 3, 10, 8, 4, 18, 1, 28, 3, 34, 8, 20, 7);
      a.line('#96d383', 1.3, 8, 7, 17, 4, 29, 6);
      a.oval(32, 10 + ((t * 10) % 9), 1, 1.7, '#7ecdf8');
    }
  }
  function paint(canvas, life, item, t, motion, thumbnail = false) {
    const scripted = item.art?.version === 2;
    const k = scripted ? 2 : min(window.devicePixelRatio || 1, 2),
      pixels = Math.round(36 * k);
    if (canvas.width !== pixels) canvas.width = canvas.height = pixels;
    const c = canvas.getContext('2d');
    c.setTransform(k, 0, 0, k, 0, 0);
    c.clearRect(0, 0, 36, 36);
    const a = new window.AgentBotLandscape(c, life.state, t);
    const { kind, type } = item;
    const age = thumbnail ? 1 : (item.progress ?? 1),
      wear = thumbnail ? 0 : item.wear || 0;
    const weather = thumbnail ? {} : air(life);
    const plant = type === 'plant',
      living = plant || type === 'animal';
    const wilt = plant ? wear * (weather.rain ? 0.72 : 1) : 0;
    const grown = (kind === 'plant' || kind === 'fir') && item.regrowing ? 1 : age;
    const scale = living ? (0.48 + 0.52 * grown) * (1 - wilt * 0.33) : 1;
    const shade = type === 'animal' ? 0 : wear;
    c.save();
    c.globalAlpha = thumbnail ? 1 : min(1, item.remaining / 3600000);
    // A script already poses its own growth, weather and aging. Keep the host's final fade.
    if (scripted) {
      window.KakaDrawing.render(a, item, weather, t, motion, state(item, weather, t), thumbnail, life);
      c.restore();
      return;
    }
    c.translate(18, 31);
    c.scale(scale, scale * (weather.hot && plant ? 0.87 : 1));
    if (plant) c.transform(1, 0, 0.14 * wilt + (weather.wind || 0) * 0.09 * sin(t * 2.2), 1, 0, 0);
    c.translate(-18, -31);
    if (shade > 0.02)
      c.filter =
        'sepia(' + shade + ') saturate(' + (1 - 0.72 * shade) + ') brightness(' + (1 - 0.21 * shade) + ')';
    if (item.art) window.KakaDrawing.render(a,item,weather,t,motion,state(item,weather,t),thumbnail,life);
    else if (type === 'animal') animal(a, kind, weather, thumbnail ? '散步' : state(item, weather, t), t, motion);
    else if (['grass', 'flowers', 'plant', 'build', 'magic', 'bouquet'].includes(kind)) {
      window.AgentBotCity.plot(
        a,
        { x: 18, y: 31, kind: kind === 'bouquet' ? 'flowers' : kind },
        1,
        kind === 'plant' ? 0.51 : 0.6,
        age === 1 && wilt < 0.45 ? 3 : 1,
      );
    } else if (kind === 'fir') {
      a.pine(18, 32, 29);
      if (age > 0.76)
        for (const [x, y] of [
          [18, 4],
          [15, 12],
          [21, 17],
          [13, 24],
          [23, 24],
        ])
          a.oval(x, y, 1.7, 1.7, x % 2 ? '#ff7b6f' : '#ffdd71');
    } else if (kind === 'bed') {
      a.at(18, 33, 0.73, 1, () =>
        a.bed({
          crop: item.crop,
          drinks: age,
          days: 1,
          stage: wilt > 0.65 ? 'wilt' : age >= 1 ? 'ripe' : 'sprout',
        }),
      );
    } else if (kind === 'snowman') {
      a.at(18, 33, 0.57, 1, () => a.snowman({ x: 0, y: 0 }, 1, 1 - wear * 0.5));
    } else if (kind === 'letter') {
      a.poly('#c69466', 4, 12, 32, 12, 32, 30, 4, 30);
      a.poly('#fff1cf', 5, 13, 31, 13, 31, 29, 5, 29);
      a.poly('#edc28d', 4, 12, 32, 12, 18, 24);
      a.oval(18, 22, 3, 3, '#db6052');
    } else {
      const mark = life.shop?.sites?.[item.index];
      a.oval(18, 31, 14, 2, '#64846d70');
      window.KakaProps.draw(
        c,
        kind,
        18,
        30,
        t,
        { ...mark, growth: { light: age * 6.5, water: wilt > 0.4 || weather.hot ? 0 : 1 } },
        kind === 'bridge' ? 0.72 : kind === 'cart' ? 0.84 : 0.93,
      );
    }
    c.filter = 'none';
    if (!item.art && plant && weather.snow) {
      const h = { grass: 24, bed: 25, plant: 3, fir: 5, bloom: 24 - age * 14 }[kind] ?? 14;
      a.oval(17, h, kind === 'fir' ? 2.5 : 4.5, 1.8, '#e7f8ff');
      a.oval(10, 31, 8, 2, '#d4effd');
    } else if (!item.art && plant && weather.rain) {
      for (const x of [10, 18, 26]) a.oval(x, 2 + ((t * 24 + x * 7) % 23), 1, 1.85, '#60bff5');
    } else if (wilt > 0.28) {
      a.oval(6, 31, 4, 1.3, '#b68b46');
      a.oval(26, 32, 3, 1.3, '#daa855');
    } else if (!living && wear > 0.45 && kind !== 'snowman') {
      a.line('#975739b0', 1, 13, 22, 16, 19, 15, 17, 18, 15);
      a.line('#ffebce99', 1, 20, 23, 23, 20);
    }
    c.restore();
  }
  window.KakaPiece = { paint, title, air, state };
})();
