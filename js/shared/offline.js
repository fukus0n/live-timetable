// 両ページから同じスコープで登録する。通信が遅い場合も画面の初期化を止めない。
export async function offlineStatus(refresh = false, displayedEvent) {
  if (!("serviceWorker" in navigator)) return null;
  let timer;
  const channel = new MessageChannel();
  async function request() {
    const workers = navigator.serviceWorker;
    const scope = new URL("./", location.href).href;
    let registration = await workers.getRegistration(scope);
    if (registration?.scope !== scope || !registration.active) {
      await workers.register("./sw.js", { scope });
      registration = await workers.ready;
    }
    return new Promise((resolve) => {
      const worker = registration.active;
      channel.port1.onmessage = event => resolve(registration.active === worker ? event.data : null);
      const type = refresh ? "REFRESH_OFFLINE_CACHE" : "GET_OFFLINE_STATUS";
      worker.postMessage({ type, displayedEvent }, [channel.port2]);
    });
  }
  try {
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => resolve(null), refresh ? 30000 : 20000);
    });
    return await Promise.race([request(), timeout]);
  } catch (error) {
    console.warn("オフライン保存状況を取得できませんでした", error);
    return null;
  } finally {
    clearTimeout(timer);
    channel.port1.close();
  }
}

export function checkedTime(status) {
  const date = new Date(status?.lastCheckedAt);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short" }).format(date);
}
