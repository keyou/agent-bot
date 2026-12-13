define("plant", "绒铃蜜果", "plant");
function frame(env, request) {
  // layers
  const ink = "#40534D";
  const green = "#91CE9D";
  const greenLight = "#D3EDAD";
  const stemColor = "#A6D19B";
  const pink = "#F8BBCB";
  const cream = "#FFF0D7";
  const gold = "#F5BD60";
  const fruitColor = request.ready ? "#FFBD80" : "#D9DE93";
  const fruitLight = "#FFF0B8";
  const dryColor = "#C5AA88";
  const dryLight = "#E9CEAD";
  const nightGreen = "#7AAFA7";
  const t = request.time;
  const growth = clamp(request.growth, 0, 1);
  const wear = clamp(request.wear, 0, 1);
  const hop = clamp(request.hop, 0, 1);
  const rain = clamp(env.rain, 0, 1);
  const snow = clamp(env.snow, 0, 1);
  const sun = clamp(env.sun, 0, 1);
  const wind = clamp(env.wind, 0, 1);
  const night = clamp(env.night, 0, 1);

  // stages
  const root = request.stage === "root";
  const sprout = request.stage === "sprout";
  const flower = request.stage === "flower";
  const fruit = request.stage === "fruit";
  const wilt = request.stage === "wilt";
  const fall = request.stage === "fall";
  const mature = flower || fruit || wilt || fall;
  const dry = wilt || fall || wear > 0.85;
  const height = root ? 5 : sprout ? 11 : flower ? 19 : fruit ? 18 : wilt ? 15 : fall ? 16 : 10;
  const top = 29 - height * (0.87 + growth * 0.13);
  const leafSize = root ? 4.7 : sprout ? 7.1 : 8.2;
  const leafColor = dry ? dryColor : night > 0.5 ? nightGreen : green;
  const veinColor = dry ? dryLight : greenLight;
  const branchColor = dry ? dryColor : stemColor;

  // actions
  const idle = request.action === "idle";
  const bloom = request.action === "bloom";
  const drop = request.action === "drop";
  const breath = idle ? sin(t * 2.2) : 0;
  const bloomPulse = bloom ? pulse(1.8) : 0;
  const shake = drop ? sin(t * 15) * 5.5 : 0;
  const bend = breath * 1.6 + wind * (3 + sin(t * 2.7) * 6) + shake + rain * 3 + (dry ? 5 : 0);
  const leafAngle = (dry ? 32 : -24) + rain * 14 + snow * 9 + night * 17 - sun * 6 - bloomPulse * 15;
  const headScale = bloom ? 0.64 + bloomPulse * 0.43 : 1;
  const headWidth = (1 - night * 0.23 - rain * 0.09) * (dry ? 0.84 : 1);
  const fullness = request.full ? 1.05 : 0.88 + growth * 0.12;
  const lift = bloomPulse * 0.8 + breath * 0.2;
  const flakePhase = t * 0.17 - floor(t * 0.17);

  oval("#DCE8D3", 18, 31.6, 14, 2.1);
  repeat(3, (i) => {
    const rx = 14 + i * 4;
    const endY = i === 1 ? 34 : 32.8;
    curve(ink, 2.1, 18, 28.8, rx, 30.4, rx + (i - 1) * 0.9, endY);
    curve("#D6BE92", 0.95, 18, 28.8, rx, 30.4, rx + (i - 1) * 0.9, endY);
  });
  oval(ink, 18, 29.1, 6.6, 4.9, -8);
  oval("#EBD5AD", 18, 29, 5.1, 3.5, -8);
  line("#FFF0CF", 0.9, 16.5, 28.5, 17.7, 28.1);

  save();
  rotate(bend, 18, 29);
  scale(1 + hop * 0.08, 1 - hop * 0.08, 18, 29);
  curve(ink, 2.8, 18, 29, 17.1 + breath * 0.3, top + 8, 18, top - lift);
  curve(branchColor, 1.35, 18, 29, 17.1 + breath * 0.3, top + 8, 18, top - lift);

  repeat(2, (i) => {
    const side = i === 0 ? -1 : 1;
    const lx = 18 + side * (root ? 3.5 : 5.1);
    const ly = 29 - height * (i === 0 ? 0.48 : 0.34) - lift;
    const angle = side * leafAngle + sin(t * 3 + i * 2) * wind * 8;
    curve(ink, 1.7, 18, ly + 2, 18 + side * 2, ly + 0.7, lx, ly);
    curve(branchColor, 0.7, 18, ly + 2, 18 + side * 2, ly + 0.7, lx, ly);
    leaf(ink, lx, ly, leafSize, root ? 2.9 : 4.5, angle);
    leaf(leafColor, lx, ly - 0.15, leafSize - 1.25, root ? 1.8 : 3.2, angle);
    line(veinColor, 0.65, lx - side * 1.5, ly + 0.2, lx + side * 1.7, ly - 0.6);
  });

  if (!mature) {
    oval(ink, 18, top - lift, root ? 3.9 : 4.7, root ? 4.5 : 5.8, -7 + bloomPulse * 9);
    oval(
      sprout ? greenLight : pink,
      18,
      top - lift - 0.1,
      root ? 2.5 : 3.2,
      root ? 3.1 : 4.3,
      -7 + bloomPulse * 9,
    );
    dot(cream, 17.4, top - lift - 0.9, 0.55);
  } else {
    repeat(3, (i) => {
      const side = i - 1;
      const bx = 18 + side * 7;
      const by = top + (i === 1 ? -1 : 2.2) - lift;
      const phase = t * 0.48 + i * 0.29 - floor(t * 0.48 + i * 0.29);
      const detached = fall || drop;
      const dx = detached ? sin(phase * 8 + i) * 2.1 : 0;
      const fy = detached ? mix(by, 30, phase * phase) : by;
      const pod = fruit || (fall && i !== 1) || (wilt && request.full);
      const turn = detached ? phase * 165 + side * 20 : sin(t * 2 + i) * 2 + rain * 5 + (dry ? side * 22 : 0);

      curve(ink, 1.9, 18, top + 5, 18 + side * 5, top - 2, bx, by);
      curve(branchColor, 0.85, 18, top + 5, 18 + side * 5, top - 2, bx, by);

      save();
      move(bx + dx, fy);
      rotate(turn, 0, 0);
      scale(headScale * headWidth, headScale * (dry ? 0.86 : 1), 0, 0);
      if (pod) {
        scale(fullness, fullness, 0, 0);
        oval(ink, 0, 0.8, 6.9, 7.8, -8);
        oval(dry ? dryColor : fruitColor, 0, 0.7, 5.5, 6.4, -8);
        oval(dry ? dryLight : fruitLight, -1.1, -0.4, 1.5, 2.8, -18);
        curve(dry ? "#A58C70" : "#D59864", 0.65, 0.8, -1, 1.8, 1, 0.7, 3.3);
        dot(ink, 0, 4, 0.48);
        leaf(leafColor, 0, -3, 4.3, 2.3, -12);
      } else {
        oval(ink, -1.5, 0, 4.8, 6.7, -24);
        oval(dry ? dryColor : pink, -1.5, -0.1, 3.4, 5.3, -24);
        oval(ink, 1.5, 0, 4.8, 6.7, 24);
        oval(dry ? dryColor : pink, 1.5, -0.1, 3.4, 5.3, 24);
        oval(ink, 0, 1.8, 4.5, 4);
        oval(dry ? dryLight : cream, 0, 1.7, 3.2, 2.7);
        dot(gold, 0, 2.6, 0.75);
      }
      restore();
    });
  }
  restore();

  // weather
  if (rain > 0.02) {
    save();
    fade(rain * 0.8);
    repeat(2, (i) => {
      const rp = t * 0.92 + i * 0.46 - floor(t * 0.92 + i * 0.46);
      const rx = 8 + i * 20;
      const ry = 3 + rp * 23;
      line("#9CCFDF", 1, rx + 0.8, ry, rx - 0.8 - wind, ry + 3.2);
    });
    restore();
  }

  if (snow > 0.02) {
    save();
    fade(snow);
    rotate(bend, 18, 29);
    scale(1 + hop * 0.08, 1 - hop * 0.08, 18, 29);
    oval("#F2FAFF", 18, top - lift - (mature ? 4.3 : 1.8), mature ? 4.2 : 3.2, 1.6);
    restore();
    save();
    fade(snow);
    star("#E5F4FF", 27 + sin(t * 1.4) * 2, 2 + flakePhase * 25, 0.85 + sin(t * 2) * 0.15);
    restore();
  }

  if (sun > 0.02) {
    save();
    fade(sun * (1 - night) * 0.7);
    glow("#FFE8A3", 7.5, 7, 2.4 + pulse(3) * 0.7);
    star("#FFE6A0", 8 + sin(t * 0.8) * 1.4, 6 + cos(t * 0.8), 0.6 + pulse(2.7) * 0.3);
    restore();
  }

  if (night > 0.02) {
    save();
    fade(night * (0.5 + pulse(2.4) * 0.35));
    glow("#BBE6CA", 26 + sin(t * 1.2) * 2, 19 + cos(t * 0.9) * 3, 1.4);
    star("#E4F5CD", 9 + cos(t * 0.8) * 2, 14 + sin(t * 1.3) * 2, 0.65 + pulse(2) * 0.25);
    restore();
  }

  on("arrival", 2, (p) => {
    save();
    fade(1 - p);
    star("#FFCE62", 18 + sin(p * 6) * 3, 12 - p * 7, 1.1 + p);
    restore();
  });
}
