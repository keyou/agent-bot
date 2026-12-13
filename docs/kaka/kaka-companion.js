define("animal", "桃耳绒貂", "plant");
function frame(env, request) {
  // layers
  const ink = "#58384e";
  const cream = "#fff1d2";
  const faceColor = "#ffbc90";
  const stage = request.stage;
  const act = request.action;
  // stages
  const young = stage === "young";
  const adult = stage === "adult";
  const old = stage === "old";
  const fur = young ? "#ffd497" : adult ? "#f28f70" : "#d6ab9e";
  // actions
  const asleep = stage === "rest" || act === "sleep";
  const walking = act === "walk";
  const hop = act === "jump";
  const chew = act === "eat" || (request.feeding && near("food", 12) && request.offer < 0.8);
  const calm = act === "idle";
  if (!asleep && !request.feeding && near("kaka", 110)) {
    face(env.kakaDx);
    walk(abs(env.kakaDx) > 38 ? env.kakaDx : 0);
    on("arrival", 0.4, (p) => {
      jump();
    });
  }
  const look = near("kaka", 150) ? clamp(sense("kakaDy") / 15, -2, 2) : 0;
  const leg = walking ? wave(0.45) * 2.3 : 0;
  const breath = asleep ? pulse(3.5) : calm ? pulse(2) : abs(leg) * 0.4;
  save();
  if (young) scale(0.76, 0.76, 18, 31);
  if (asleep) scale(1, 0.74, 18, 31);
  move(0, -breath);
  const swing = asleep ? 0 : sway(1.65, 10);
  oval(ink, 8, 21, 11, 19, -30 + swing);
  oval(fur, 8, 21, 9, 17, -30 + swing);
  oval(cream, 6, 16, 8, 8, -30 + swing);
  repeat(2, (i) => {
    const d = i * 2 - 1;
    const x = 17 + d * 4.7 + d * leg;
    const y = hop ? 25 : 29 + min(0, d * leg);
    oval(ink, x, y, 6, 5);
    oval(cream, x, y, 4, 3);
  });
  oval(ink, 17, 23, 19, 14);
  oval(fur, 17, 23, 17, 12);
  oval(cream, 19, 25, 11, 8);
  save();
  move(asleep ? -3 : 0, asleep ? 4 : chew ? 4 + pulse(0.25) : look);
  if (chew) rotate(14, 22, 14);
  if (hop) rotate(-12, 22, 14);
  repeat(2, (i) => {
    const x = 15 + i * 13;
    const tilt = (2 * i - 1) * (env.rain ? 34 : 10);
    oval(ink, x, 7, 8, 12, tilt);
    oval(fur, x, 7, 6, 10, tilt);
    oval("#ff9694", x, 7, 3.5, 7, tilt);
  });
  oval(ink, 21, 15, 23, 18);
  oval(fur, 21, 15, 21, 16);
  oval(cream, 22, 17, 18, 11);
  repeat(2, (i) => {
    const x = 19 + i * 9;
    if (asleep || blink(3.5)) curve(ink, 1.2, x - 1.6, 15, x, 17, x + 1.6, 15);
    else {
      oval(ink, x, 15, 2.9, 4);
      dot("#ffffff", x + 0.5, 14, 0.74);
    }
    oval(faceColor, x - 1, 18, 3, 1.7);
    if (old) line(cream, 1.8, x - 2, 12, x, 11);
  });
  oval(ink, 24, 17.3, 2.9, 1.9);
  if (chew) oval(ink, 24, 20, 3, 1 + 2 * pulse(0.23));
  else curve(ink, 1, 22.6, 19, 24, 20.6, 25.4, 19);
  restore();
  if (asleep) {
    oval(ink, 14, 25, 21, 10, -9);
    oval(fur, 14, 25, 19, 8, -9);
    oval(cream, 21, 24, 7, 7);
  }
  restore();
  // weather
  if (env.rain) {
    line("#43805d", 1.2, 8, 22, 13, 5);
    leaf("#4ab68e", 17, 5, 8, 27, 80);
  }
  if (env.snow) curve("#eb5670", 3, 13, 21, 18, 25, 26, 23);
  if (env.sun && !asleep) star("#ffde70", 10, 7 + wave(1.8), 1.4);
  if (env.night) glow("#a7d8ff", 26, 8, 5 + pulse(2));
  if (env.wind > 0.4) leaf("#efad80", 7 + sway(1, 4), 10, 3, 7, 60);
  on("arrival", 1.5, (p) => {
    star("#ffc95b", 23, 9 - 6 * p, 3 - 2 * p);
  });
  on("feeding", 1.2, (p) => {
    dot("#ff8ca0", 32, 13 - 7 * p, 1.5 * (1 - p));
  });
  on("departure", 2, (p) => {
    glow("#fdd3af", 7, 11 - 5 * p, 4 * (1 - p));
  });
}
