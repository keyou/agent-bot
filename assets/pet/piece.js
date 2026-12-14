// Draw at a constant footprint. Age changes the artwork, never its hit target.
(() => {
  const { min, max, sin, cos, abs } = Math;
  const titles = {
    grass: '小草甸',
    flowers: '花丛',
    plant: '果树',
    build: '林间木屋',
    farm: '丰收农场',
    factory: '齿轮加工厂',
    pump: '灌溉水车',
    magic: '探矿晶簇',
    bloom: '小花',
    mill: '风车',
    cart: '丰收货车',
    tent: '田间帐篷',
    bridge: '灌溉水槽',
    lantern: '萤火灯',
    swing: '牧草晾架',
    snowman: '雪人',
    bed: '菜畦',
    rabbit: '白兔',
    deer: '小鹿',
    fir: '圣诞树',
    pine: '松树',
    letter: '留种袋',
    bouquet: '花束',
  };
  const title = (item) =>
    (item.kind === 'letter' && titles.letter) || item.title || { tomato: '番茄', pumpkin: '南瓜', radish: '萝卜' }[item.crop] || titles[item.kind];
  function air(life) {
    const { weather = {}, sky } = life.state;
    const local = life.pet.world?.visibleSky ?? sky;
    const rain = local === 'rain';
    const snow = local === 'snow';
    return {
      rain,
      snow,
      // The server accounts for temperature and wind. A local sky effect can also interrupt a walk.
      shelter: !!weather.shelter || rain || snow || local === 'fog',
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
    if (item.art && !item.art.key && item.type === 'plant') {
      const frame = window.KakaDrawing.stage(item)[0];
      return { root:'扎根', sprout:'萌芽', flower:'花期', fruit:'可采收', wilt:'枯萎', fall:'凋落' }[frame];
    }
    if (item.type === 'animal') {
      if (item.incubating) return '孵化中';
      if (item.wear >= 0.62) return '熟睡';
      if (item.id && item.id === weather.waiting) return '等开饭';
      // Stagger brief wakeful spells so the animals don't all stir at once.
      if (weather.shelter || weather.snow || weather.rain || weather.hot) {
        const offset = parseInt(item.id?.slice(-4), 16) || 0;
        if ((t + offset) % 60 < 52) return '打盹';
        if (weather.rain) return '躲雨';
        return weather.snow || weather.cold ? '取暖' : '歇脚';
      }
      if (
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
  function nest(a, item, t) {
    const c = a.c, late = item.hatchIn <= 30 * 60000;
    a.oval(18, 31, 15, 2.5, '#2a354233');
    a.oval(18, 25, 14, 5, '#98643b');
    c.save();
    c.translate(18, 26);
    c.rotate(sin(t * 6) * max(0, cos(t * 1.1)) ** 8 * (late ? 0.13 : 0.04));
    a.oval(0, -8, 9, 11.5, '#559993');
    a.oval(0, -9, 8, 10.5, '#bdebe0');
    a.oval(-2, -12, 5, 6.5, '#ecfff4');
    a.oval(-4, -8, 2, 1.7, '#73bfb5');
    a.oval(3, -14, 1.4, 1.4, '#73bfb5');
    a.oval(4, -5, 2.2, 2.2, '#73bfb5');
    if (late) a.line('#447b78', 1.3, -1, -19, 1, -14, -2, -12, 1, -9);
    c.restore();
    a.oval(18, 28, 13, 4, '#bc8246');
    a.line('#f3c773', 2.2, 5, 24, 10, 27, 19, 28, 29, 25);
    a.line('#dfab60', 1.6, 12, 30, 23, 29, 31, 24);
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
      if (motion?.hop) c.translate(0, -5 * motion.hop);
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
  const fieldWidth = 104;
  const timber = item => item.kind === 'pine' || item.kind === 'fir';
  const footprint = item => item?.kind === 'grass' || item?.kind === 'bed' ? fieldWidth : 36;

  // One field has one growth clock and one harvest. Shoots grow in place across the whole bed.
  function field(a, item, width, age, wilt, weather, t) {
    const grass = item.kind === 'grass';
    const mid = width / 2, base = 30;
    const growth = (0.38 + 0.62 * age) * (1 - wilt * 0.42) * (weather.hot ? 0.9 : 1);
    const sway = (weather.wind || 0) * 2;
    const shade = wilt > 0.4 ? '#ae8044' : '#398355';
    const light = wilt > 0.2 ? '#e9c46a' : '#b0dc66';
    const green = wilt > 0.3 ? '#bf9e48' : '#6fbb55';
    a.oval(mid, base + 2, mid - 1, 2.6, '#36503b44');
    a.oval(mid, base, mid - 2, 3.5, grass ? shade : '#825038');
    a.oval(mid, base - 1, mid - 3, 2.8, grass ? green : weather.rain ? '#905339' : '#b67448');
    if (grass) {
      for (let x = 6; x < width - 4; x += 4) {
        const y = base + sin(x * 4);
        const h = growth * (7.5 + 2.6 * sin(x * 1.7));
        const lean = sway * sin(t * 2 + x / 18) + wilt * 2;
        a.poly(shade, x - 2, y, x - 4 + lean, y - h * 0.8, x + 1, y - 1);
        a.poly(x % 8 === 2 ? light : green, x - 1, y, x + lean, y - h, x + 2, y);
        a.poly(light, x, y, x + 4 + lean, y - h * 0.6, x + 2, y);
        if (weather.snow) a.oval(x, y - h * 0.55, 2.6, 1.3, '#e5f6ff');
      }
    } else {
      const count = width === fieldWidth ? 5 : 2;
      for (let i = 0; i < count; i++) {
        const x = (i + 0.5) * width / count;
        const y = base - 1 + sin(i * 5);
        const lean = sway * sin(t * 2 + i * 0.7) + wilt * 3;
        const ripe = min(1, max(0, age * 2 - 0.72));
        a.oval(x, y + 1, 6.5, 1.5, '#61361f99');
        a.at(x, y, growth * (0.94 + 0.08 * cos(i * 4)), 1, () => {
          const top = -2 - ripe * 5;
          for (const side of [-1, 1]) {
            a.poly(shade, 0, top + 2, side * 6 + lean, top - 1, side * 8 + lean, top - 6, side * 3, top - 5);
            a.line(green, 1.6, 0, top, side * 5 + lean, top - 4);
          }
          a.poly(light, 0, top + 1, lean - 2.5, top - 6, lean, top - 10, lean + 2.5, top - 7);
          if (ripe) {
            const pumpkin = item.crop === 'pumpkin';
            const color = pumpkin ? '#ffac33' : item.crop === 'tomato' ? '#f45a41' : '#ed5b7c';
            a.oval(0, -3 * ripe, (pumpkin ? 7 : 5) * ripe, 4.5 * ripe, color);
            a.oval(-1.6 * ripe, -5 * ripe, 1.6 * ripe, ripe, '#fff0b9');
            if (pumpkin) a.oval(0, -3 * ripe, 2.8 * ripe, 4.4 * ripe, '#ffcd51');
            else if (item.crop !== 'tomato') a.oval(0, 0, 3.8 * ripe, 1.5 * ripe, '#fff4d4');
          }
          if (weather.snow) a.oval(lean, top - 6, 4, 1.8, '#e5f6ff');
        });
        a.oval(x + 6, base, 1.6, 1, '#e4a468');
      }
    }
    if (weather.rain)
      for (let x = 8; x < width; x += 15) a.oval(x, 7 + (t * 28 + x * 2) % 22, 0.9, 1.6, '#7dc8ff');
  }
  const opacity = item => min(1, item.remaining / 3600000);
  // Hours at each second of the reel. Give short stages (sprouting, hatching)
  // time on screen while skipping most of the long adult plateau.
  const hours = {
    animal: [0, 4, 12, 22, 32, 42, 48],
    plant: [0, 0.4, 1, 2, 16, 21, 24],
    object: [0, 5, 9, 12, 16, 20, 24],
  };
  function preview(canvas, life, source, elapsed) {
    const curve = hours[source.type] || hours.object;
    const t = elapsed % (curve.length - 1);
    const i = Math.floor(t);
    const age = curve[i] + (curve[i + 1] - curve[i]) * (t - i);
    const animal = source.type === 'animal', plant = source.type === 'plant';
    const wear = max(0, (age - (animal ? 32 : plant ? 16 : 8)) / (plant ? 8 : 16));
    const progress = animal ? min(1, max(0, age - 4) / 8) : plant ? min(1, age / 2) : 1;
    const jump = (t - 2.3) / 0.72;
    const item = {
      ...source, wear, progress, remaining: (curve.at(-1) - age) * 3600000,
      incubating: animal && age < 4, hatchIn: max(0, 4 - age) * 3600000,
      full: animal && wear > 0.18, ready: plant && progress === 1 && wear < 0.12, regrowing: false,
    };
    const using = !plant && !animal && t >= 1.4 && t < 3.4;
    const rain = plant ? t >= 0.8 && t < 2 : using && item.art?.use === 'shelter';
    const night = animal && t >= 5;
    const weather = { sky: rain ? 'rain' : night ? 'cloud' : 'sun', sun: !rain && !night,
      wind: rain ? 0.6 : 0.35, rain, night, harvesting: using };
    const motion = {
      previewWeather: weather, walking: animal && t >= 1 && t < 2.3,
      hop: animal ? max(0, 4 * jump * (1 - jump)) : 0,
      eating: animal && jump >= 1 && !item.full,
    };
    paint(canvas, life, item, t, motion);
    let label = state(item, weather, t);
    if (animal && !item.incubating) {
      if (motion.walking) label = '学步';
      else if (motion.hop) label = '跳跃';
      else if (motion.eating) label = '进食';
      else if (wear > 0.18 && wear < 0.62) label = '渐老';
    } else if (using && item.art) label = rain ? '遮雨' : '使用中';
    return { label, fraction: t / (curve.length - 1) };
  }
  function paint(canvas, life, item, t, motion, thumbnail = false) {
    const scripted = item.art?.version === 2;
    const native = item.art?.version === 3;
    const inCard = thumbnail || !!motion?.previewWeather;
    const k = scripted || native || inCard ? 2 : min(window.devicePixelRatio || 1, 2);
    const width = inCard ? 36 : footprint(item);
    if (canvas.width !== Math.round(width * k)) canvas.width = Math.round(width * k);
    if (canvas.height !== Math.round(36 * k)) canvas.height = Math.round(36 * k);
    const weather = motion?.previewWeather ?? (thumbnail ? {} : air(life));
    if (native && item.incubating) window.KakaCanvas.reset(canvas);
    // Leave the previous bitmap in place while the worker draws its successor.
    if (native && !item.incubating) {
      if (window.KakaCanvas.paint(canvas, life, item, t, motion, weather, state(item, weather, t), thumbnail)) return;
      const fallback = { animal: 'rabbit', plant: 'plant', object: 'mill' }[item.type];
      item = { ...item, art: undefined, kind: item.art.key ? item.kind : fallback };
    }
    const c = canvas.getContext('2d');
    c.setTransform(k, 0, 0, k, 0, 0);
    c.clearRect(0, 0, width, 36);
    const a = new window.AgentBotLandscape(c, life.state, t);
    const { kind, type } = item;
    const age = thumbnail ? 1 : (item.progress ?? 1),
      wear = thumbnail ? 0 : item.wear || 0;
    const plant = type === 'plant',
      living = plant || type === 'animal';
    const wilt = plant ? wear * (weather.rain ? 0.72 : 1) : 0;
    const grown = kind === 'plant' && item.regrowing ? 1 : age;
    const scale = living ? (0.48 + 0.52 * grown) * (1 - wilt * 0.33) : 1;
    const shade = type === 'animal' ? 0 : wear;
    c.save();
    c.globalAlpha = thumbnail ? 1 : opacity(item);
    if (motion?.previewWeather && !living && t < 0.5) {
      const u = 1 - t / 0.5;
      const appear = 1 - u * u * cos(t * 10);
      c.translate(18, 31);
      c.scale(appear, appear);
      c.translate(-18, -31);
    }
    if (item.incubating) {
      nest(a, item, t);
      c.restore();
      return;
    }
    if (footprint(item) === fieldWidth) {
      field(a, item, width, age, wilt, weather, t);
      c.restore();
      return;
    }
    // A script already poses its own growth, weather and aging. Keep the host's final fade.
    if (scripted) {
      window.KakaDrawing.render(a, item, weather, t, motion, state(item, weather, t), thumbnail, life);
      c.restore();
      return;
    }
    if (timber(item) && !thumbnail && item.regrowing && age < 0.5) {
      a.line('#946043', 7, 18, 31, 18, 27);
      a.oval(18, 27, 4, 1.6, '#ffce83');
    }
    c.translate(18, 31);
    if (timber(item)) {
      if (motion?.fall) {
        c.rotate(motion.fall * 0.9);
        c.scale(1 - motion.fall, 1 - motion.fall);
      } else if (item.regrowing && !thumbnail) {
        const sprout = min(1, age * 2);
        c.scale(sprout, sprout);
      }
    }
    if (motion?.previewWeather && type === 'animal') c.scale(0.83, 0.83);
    c.scale(scale, scale * (weather.hot && plant ? 0.87 : 1));
    if (plant) c.transform(1, 0, 0.14 * wilt + (weather.wind || 0) * 0.09 * sin(t * 2.2), 1, 0, 0);
    c.translate(-18, -31);
    if (shade > 0.02)
      c.filter =
        'sepia(' + shade + ') saturate(' + (1 - 0.72 * shade) + ') brightness(' + (1 - 0.21 * shade) + ')';
    if (item.art) window.KakaDrawing.render(a,item,weather,t,motion,state(item,weather,t),thumbnail,life);
    else if (type === 'animal') animal(a, kind, weather, thumbnail ? '散步' : state(item, weather, t), t, motion);
    else if (['flowers', 'plant', 'build', 'magic', 'bouquet'].includes(kind)) {
      window.AgentBotCity.plot(
        a,
        { x: 18, y: 31, kind: kind === 'bouquet' ? 'flowers' : kind, tall: true },
        1,
        kind === 'plant' ? 0.51 : 0.6,
        age === 1 && wilt < 0.45 ? 3 : 1,
      );
    } else if (timber(item)) {
      a.pine(18, 32, 29);
      if (kind === 'fir' && age > 0.76)
        for (const [x, y] of [
          [18, 4],
          [15, 12],
          [21, 17],
          [13, 24],
          [23, 24],
        ])
          a.oval(x, y, 1.7, 1.7, x % 2 ? '#ff7b6f' : '#ffdd71');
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
      const h = { plant: 3, fir: 5, bloom: 24 - age * 14 }[kind] ?? 5;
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
  window.KakaPiece = { paint, preview, title, air, state, footprint, fieldWidth, opacity, timber };
})();
