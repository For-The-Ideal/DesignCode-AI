package handler

import (
	"fmt"
	"frontend_api/internal/model"
	"frontend_api/internal/repository"
	"frontend_api/utils"
	"log"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

// ═══════════════════════════════════════════════
//  VisitHandler — 页面访问日志
//  Report 公开（前端路由插件上报）；Stats / List 仅管理员
// ═══════════════════════════════════════════════

// VisitHandler 访问日志处理器
type VisitHandler struct {
	visitRepo *repository.VisitRepository
}

// NewVisitHandler 创建访问日志处理器
func NewVisitHandler(repo *repository.VisitRepository) *VisitHandler {
	return &VisitHandler{visitRepo: repo}
}

// VisitReportRequest 访问上报参数
type VisitReportRequest struct {
	Path      string `json:"path" binding:"required"`
	Referer   string `json:"referer"`
	VisitorID string `json:"visitor_id"`
}

// Report 上报一次页面访问（公开接口）
//
//	POST /api/v1/visit/report
func (h *VisitHandler) Report(c *gin.Context) {
	var req VisitReportRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		utils.BadRequest(c, "参数校验失败: "+err.Error())
		return
	}

	path := strings.TrimSpace(req.Path)
	if !strings.HasPrefix(path, "/") {
		utils.BadRequest(c, "path 无效")
		return
	}
	// 只统计首页访问：站内其他页面（任务列表 / 代码生成等）属于登录后操作，不计入访问量
	if strings.SplitN(path, "?", 2)[0] != "/" {
		utils.Success(c, gin.H{}, "已忽略")
		return
	}

	ua := truncateText(c.GetHeader("User-Agent"), 512)
	entry := &model.VisitLog{
		Path:      truncateText(path, 255),
		IP:        truncateText(clientIP(c), 64),
		VisitorID: truncateText(req.VisitorID, 64),
		UserAgent: ua,
		Referer:   truncateText(req.Referer, 512),
		Device:    detectVisitDevice(ua),
	}

	// 统计失败不影响页面使用：记录错误日志后仍返回成功
	if err := h.visitRepo.Create(entry); err != nil {
		log.Printf("[Visit] 写入访问日志失败: %v", err)
	}
	utils.Success(c, gin.H{}, "success")
}

// Stats 访问统计概览（管理员）
//
//	GET /api/v1/admin/visits/stats?start=2026-11-10&end=2026-11-16
func (h *VisitHandler) Stats(c *gin.Context) {
	start, end, err := parseVisitRange(c)
	if err != nil {
		utils.BadRequest(c, err.Error())
		return
	}

	stats, err := h.visitRepo.Stats(start, end)
	if err != nil {
		utils.InternalError(c, "获取访问统计失败: "+err.Error())
		return
	}
	utils.Success(c, stats, "success")
}

// List 访问明细分页（管理员）
//
//	GET /api/v1/admin/visits?start=2026-11-10&end=2026-11-16&page=1&page_size=20
func (h *VisitHandler) List(c *gin.Context) {
	start, end, err := parseVisitRange(c)
	if err != nil {
		utils.BadRequest(c, err.Error())
		return
	}

	page := 1
	if v := strings.TrimSpace(c.Query("page")); v != "" {
		n, convErr := strconv.Atoi(v)
		if convErr != nil || n < 1 {
			utils.BadRequest(c, "page 参数无效")
			return
		}
		page = n
	}

	pageSize := 20
	if v := strings.TrimSpace(c.Query("page_size")); v != "" {
		n, convErr := strconv.Atoi(v)
		if convErr != nil || n < 1 {
			utils.BadRequest(c, "page_size 参数无效")
			return
		}
		pageSize = n
	}
	if pageSize > 100 {
		pageSize = 100
	}

	rows, total, err := h.visitRepo.List(start, end, page, pageSize)
	if err != nil {
		utils.InternalError(c, "获取访问明细失败: "+err.Error())
		return
	}
	utils.Success(c, gin.H{
		"list":      rows,
		"total":     total,
		"page":      page,
		"page_size": pageSize,
	}, "success")
}

// parseVisitRange 解析 start/end（YYYY-MM-DD），返回左闭右开区间 [start, end)。
// 缺省为最近 7 天（含今天）；单日筛选时 end 会自动加一天。
func parseVisitRange(c *gin.Context) (time.Time, time.Time, error) {
	now := time.Now()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())

	start := today.AddDate(0, 0, -6)
	end := today.AddDate(0, 0, 1)

	if v := strings.TrimSpace(c.Query("start")); v != "" {
		t, err := time.ParseInLocation("2006-01-02", v, time.Local)
		if err != nil {
			return time.Time{}, time.Time{}, fmt.Errorf("start 日期格式应为 YYYY-MM-DD")
		}
		start = t
	}
	if v := strings.TrimSpace(c.Query("end")); v != "" {
		t, err := time.ParseInLocation("2006-01-02", v, time.Local)
		if err != nil {
			return time.Time{}, time.Time{}, fmt.Errorf("end 日期格式应为 YYYY-MM-DD")
		}
		end = t.AddDate(0, 0, 1)
	}

	if !start.Before(end) {
		return time.Time{}, time.Time{}, fmt.Errorf("开始日期不能晚于结束日期")
	}
	if end.Sub(start) > 366*24*time.Hour {
		return time.Time{}, time.Time{}, fmt.Errorf("查询范围不能超过 366 天")
	}
	return start, end, nil
}

// clientIP 取访客真实 IP：Nginx / Nuxt 透传的 X-Real-IP 优先，其次 X-Forwarded-For 首段
func clientIP(c *gin.Context) string {
	if ip := strings.TrimSpace(c.GetHeader("X-Real-IP")); ip != "" {
		return ip
	}
	if xff := strings.TrimSpace(c.GetHeader("X-Forwarded-For")); xff != "" {
		if idx := strings.IndexByte(xff, ','); idx >= 0 {
			xff = xff[:idx]
		}
		return strings.TrimSpace(xff)
	}
	host, _, err := net.SplitHostPort(c.Request.RemoteAddr)
	if err != nil {
		return c.Request.RemoteAddr
	}
	return host
}

// detectVisitDevice 根据 UA 粗分设备类型
func detectVisitDevice(ua string) string {
	s := strings.ToLower(ua)
	if s == "" {
		return model.VisitDeviceUnknown
	}
	for _, kw := range []string{"bot", "spider", "crawler", "slurp", "bingpreview"} {
		if strings.Contains(s, kw) {
			return model.VisitDeviceBot
		}
	}
	for _, kw := range []string{"mobile", "android", "iphone", "ipad", "ipod"} {
		if strings.Contains(s, kw) {
			return model.VisitDeviceMobile
		}
	}
	return model.VisitDeviceDesktop
}

// truncateText 按字符数截断，避免超出数据库字段长度
func truncateText(s string, max int) string {
	s = strings.TrimSpace(s)
	if max <= 0 {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= max {
		return s
	}
	return string(runes[:max])
}
