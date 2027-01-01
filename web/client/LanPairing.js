async function readCode(file) {
  if (!file || file.size > 8 * 1024 * 1024) throw Error("请选择小于 8 MB 的二维码图片");
  const bitmap = await createImageBitmap(file);
  try {
    const { width, height } = bitmap;
    if (width * height > 16000000) throw Error("图片尺寸过大，请裁剪二维码后重试");
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    const { default: decode } = await import(/* webpackChunkName: "lan-qr" */ "jsqr");
    const value = decode(context.getImageData(0, 0, width, height).data, width, height)?.data;
    if (!value?.startsWith("agentbot-pair://join#")) throw Error("未识别到 Workspace 配对二维码");
    return value;
  } finally {
    bitmap.close();
  }
}

export function pairingForm(bridge, note, done, back) {
  const form = document.createElement("form");
  form.className = "lan-pairing";
  form.innerHTML =
    "<strong>配对局域网电脑</strong><p>在目标电脑运行 <code>agentbot lan invite</code>，粘贴配对链接或导入二维码。</p>" +
    '<input type="password" autocomplete="off" maxlength="8192" required aria-label="配对链接" placeholder="粘贴配对链接">' +
    '<input type="file" accept="image/png,image/jpeg,image/webp" hidden>' +
    '<button type="button">导入二维码图片</button><footer><button type="button">返回</button><button type="submit">申请配对</button></footer>';
  const [field, image] = form.querySelectorAll("input");
  const [choose, cancel, submit] = form.querySelectorAll("button");
  let pending = false;
  choose.onclick = () => image.click();
  image.onchange = async () => {
    if (!image.files.length) return;
    choose.disabled = submit.disabled = true;
    try {
      field.value = await readCode(image.files[0]);
      note.textContent = "已读取二维码，请确认来源可信后申请配对。";
    } catch (e) {
      field.value = "";
      note.textContent = e.message;
    } finally {
      image.value = "";
      choose.disabled = submit.disabled = false;
    }
  };
  const listen = bridge.controls((event) => {
    if (pending && event.type === "lan-request") note.textContent = "请在目标电脑核对并批准申请 " + event.id;
  });
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (pending || submit.disabled) return;
    pending = field.disabled = submit.disabled = choose.disabled = true;
    note.textContent = "正在连接…";
    try {
      await bridge.pairLan(field.value.trim());
      pending = false;
      if (form.isConnected) done();
    } catch (e) {
      if (form.isConnected) note.textContent = e.message;
    } finally {
      pending = field.disabled = submit.disabled = choose.disabled = false;
    }
  };
  cancel.onclick = back;
  return {
    form,
    dispose() {
      listen();
      field.value = "";
      if (pending) void bridge.cancelPair();
      form.remove();
    },
  };
}

export function addressForm(bridge, target, note, done, back) {
  const form = document.createElement("form");
  form.className = "lan-pairing";
  form.innerHTML =
    "<strong>更新局域网地址</strong><p>在原电脑运行 <code>agentbot lan status</code>，填入新的 HTTPS 地址。验证设备身份后保留原配对。</p>" +
    '<input type="url" required maxlength="128" autocomplete="off" aria-label="新的局域网地址" placeholder="https://192.168.1.20:8443">' +
    '<footer><button type="button">返回</button><button type="submit">验证并保存</button></footer>';
  const field = form.querySelector("input");
  const [cancel, submit] = form.querySelectorAll("button");
  cancel.onclick = back;
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    field.disabled = cancel.disabled = submit.disabled = true;
    note.textContent = "正在验证设备身份…";
    try {
      await bridge.updateLanAddress(target.key, field.value);
      if (form.isConnected) done();
    } catch {
      if (form.isConnected) note.textContent = "地址未更新。请关闭此设备的工作台窗口，并检查新地址和配对是否有效。";
    } finally {
      field.disabled = cancel.disabled = submit.disabled = false;
    }
  };
  return { form, dispose: () => form.remove() };
}
