// setup-preload 桥：首次运行向导只暴露两件事——
//   pick(kind)：弹系统选择框（kind='python' 选解释器，'root' 选模型目录），返回路径；取消返回空串。
//   close()：用户点「先跳过 / 保存完」后关掉向导窗。
// 向导页的写操作仍走 HTTP + 令牌，这里不碰配置、不读文件。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('petSetup', {
  pick(kind) {
    return ipcRenderer.invoke('setup:pick', kind === 'python' ? 'python' : 'root');
  },
  close() {
    ipcRenderer.send('setup:close');
  },
});
