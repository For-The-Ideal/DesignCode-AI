package model

import "time"

// ═══════════════════════════════════════════════
//  VisitLog — 页面访问日志
//  对应数据库表：visit_log
//  由前端路由插件上报，用于统计访问量（PV）与独立访客（UV）
// ═══════════════════════════════════════════════

// 设备类型
const (
	VisitDeviceDesktop = "desktop" // 桌面浏览器
	VisitDeviceMobile  = "mobile"  // 手机 / 平板
	VisitDeviceBot     = "bot"     // 爬虫
	VisitDeviceUnknown = "unknown" // 无法识别（UA 为空）
)

// VisitLog 单次页面访问
type VisitLog struct {
	ID        uint      `gorm:"primarykey" json:"id"`
	Path      string    `gorm:"size:255;not null;index:idx_visit_log_path" json:"path"` // 页面路径（含 query）
	IP        string    `gorm:"size:64;not null;index:idx_visit_log_ip" json:"ip"`      // 访客 IP（Nginx 透传真实 IP）
	VisitorID string    `gorm:"size:64;index:idx_visit_log_visitor" json:"visitor_id"`  // 浏览器匿名标识（localStorage UUID）
	UserAgent string    `gorm:"size:512" json:"user_agent"`                             // 浏览器 UA
	Referer   string    `gorm:"size:512" json:"referer"`                                // 来源页
	Device    string    `gorm:"size:20;not null;default:unknown" json:"device"`         // desktop|mobile|bot|unknown
	CreatedAt time.Time `gorm:"index:idx_visit_log_created_at" json:"created_at"`       // 访问时间
}

// TableName 指定表名
func (VisitLog) TableName() string {
	return "visit_log"
}
