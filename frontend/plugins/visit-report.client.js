import { visitApi } from "~/api/visit";

const VISITOR_KEY = "dc_visitor_id";

// 匿名访客标识：localStorage 持久化，用于 UV 统计（清缓存 / 换浏览器会算新访客）
const getVisitorId = () => {
  try {
    let id = localStorage.getItem(VISITOR_KEY);
    if (!id) {
      id = crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(VISITOR_KEY, id);
    }
    return id;
  } catch {
    return "";
  }
};

// 页面访问上报：只统计首页访问（关注“有多少人访问过这个网址”），
// 站内其他页面（任务列表 / 代码生成等）属于登录后操作，不计入访问量
export default defineNuxtPlugin((nuxtApp) => {
  const router = useRouter();
  let lastPath = "";
  let firstReport = true;

  const report = (fullPath) => {
    if (!fullPath) return;
    // 仅首页；/logs 管理等其他页面一律不记录
    if (fullPath.split("?")[0] !== "/") return;
    // 首次由 app:mounted 兜底、后续由 afterEach 触发，同一路径只记一次
    if (fullPath === lastPath) return;
    lastPath = fullPath;

    // 路由钩子内已脱离 Nuxt 上下文，包一层 runWithContext，httpRequest 才能取到请求头
    nuxtApp.runWithContext(() => {
      visitApi.report({
        path: fullPath,
        // 只有进入站点的首次访问带来源，站内跳转不重复记录
        referer: firstReport && typeof document !== "undefined" ? document.referrer : "",
        visitor_id: getVisitorId(),
      });
      firstReport = false;
    });
  };

  // 首次加载：afterEach 可能错过初始导航，挂载完成后按当前路由补一次
  nuxtApp.hook("app:mounted", () => {
    report(router.currentRoute.value.fullPath);
  });

  // 站内路由切换
  router.afterEach((to) => {
    report(to.fullPath || to.path);
  });
});
