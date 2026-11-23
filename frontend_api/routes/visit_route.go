package routes

import (
	"frontend_api/internal/handler"

	"github.com/gin-gonic/gin"
)

// InitVisitRoutes 初始化访问日志路由（公开上报）
//
// 请求路径：
//
//	POST /api/v1/visit/report → 上报一次页面访问
func InitVisitRoutes(v1 *gin.RouterGroup, visitHandler *handler.VisitHandler) {
	visit := v1.Group("/visit")
	{
		// POST /api/v1/visit/report → 上报页面访问（前端路由插件调用）
		visit.POST("/report", visitHandler.Report)
	}
}
