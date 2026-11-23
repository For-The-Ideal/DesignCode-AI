import httpRequest from "~/utils/request";

export const visitApi = {

  // 上报一次页面访问（公开接口，前端路由插件调用）
  async report(params = {}) {
    let options = {
      url: `/api/v1/visit/report`,
      method: "post",
      params,
      server: false,
    };
    let result = await httpRequest.post(options);
    return result;
  },

  // 访问统计概览（管理员：PV/UV/趋势/Top 页面）
  async getStats(params = {}) {
    let options = {
      url: `/api/v1/admin/visits/stats`,
      method: "get",
      params,
      server: false,
    };
    let result = await httpRequest.post(options);
    return result;
  },

  // 访问明细分页（管理员）
  async getList(params = {}) {
    let options = {
      url: `/api/v1/admin/visits`,
      method: "get",
      params,
      server: false,
    };
    let result = await httpRequest.post(options);
    return result;
  },
};
