import { createElement, Pencil } from 'lucide';
import './device-name.css';

export function deviceNameButton() {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'device-name-edit';
  button.title = '重命名设备';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-haspopup', 'dialog');
  button.append(createElement(Pencil, { width: 15, height: 15, 'aria-hidden': 'true' }));
  return button;
}

export function editDeviceName(name, save, restoreFocus) {
  const dialog = document.createElement('dialog');
  dialog.className = 'device-name-dialog';
  dialog.setAttribute('aria-labelledby', 'device-name-heading');
  dialog.innerHTML = `<form>
    <h2 id="device-name-heading">重命名设备</h2>
    <label>设备名称<input name="deviceName" maxlength="100" required autocomplete="off" autofocus></label>
    <p role="alert"></p>
    <footer><button type="button">取消</button><button type="submit">保存</button></footer>
  </form>`;
  const input = dialog.querySelector('input'), error = dialog.querySelector('p');
  const [cancel, submit] = dialog.querySelectorAll('button');
  input.value = name;
  input.oninput = () => {
    error.textContent = '';
    submit.disabled = !input.value.trim() || input.value.trim() === name;
  };
  input.oninput();
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (input.disabled) event.preventDefault(); };
  dialog.onclose = () => { dialog.remove(); restoreFocus?.focus({ preventScroll: true }); };
  dialog.querySelector('form').onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    input.disabled = cancel.disabled = submit.disabled = true;
    try {
      await save(input.value.trim());
      dialog.close();
    } catch (failure) {
      error.textContent = failure.message || '设备名称未保存，请重试。';
      input.disabled = cancel.disabled = submit.disabled = false;
      input.focus();
    }
  };
  document.body.append(dialog);
  dialog.showModal();
  input.select();
  return dialog;
}
