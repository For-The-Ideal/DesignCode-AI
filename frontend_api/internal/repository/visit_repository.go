package repository

import (
	"frontend_api/internal/model"
	"frontend_api/pkg/mysql"
	"time"
)

// ═══════════════════════════════════════════════
//  Visit Repository - 页面访问日志
//  提供：写入访问记录 + 统计概览 + 明细分页
// ═══════════════════════════════════════════════

// VisitRepository 访问日志存储
type VisitRepository struct{}

// NewVisitRepository 创建访问日志存储
func NewVisitRepository() *VisitRepository {
	return &VisitRepository{}
}

// ── 响应结构 ──

// VisitDailyPoint 每日访问统计
type VisitDailyPoint struct {
	Date string `gorm:"column:date" json:"date"`
	PV   int64  `gorm:"column:pv" json:"pv"`
	UV   int64  `gorm:"column:uv" json:"uv"`
}

// VisitPathCount 页面访问次数
type VisitPathCount struct {
	Path  string `gorm:"column:path" json:"path"`
	Count int64  `gorm:"column:count" json:"count"`
}

// VisitStats 访问统计概览
type VisitStats struct {
	TotalPV  int64             `json:"total_pv"`  // 累计访问量（全部时间）
	TotalUV  int64             `json:"total_uv"`  // 累计独立访客（全部时间）
	PV       int64             `json:"pv"`        // 筛选范围内访问量
	UV       int64             `json:"uv"`        // 筛选范围内独立访客
	TodayPV  int64             `json:"today_pv"`  // 今日访问量
	TodayUV  int64             `json:"today_uv"`  // 今日独立访客
	Daily    []VisitDailyPoint `json:"daily"`     // 范围内每日趋势
	TopPaths []VisitPathCount  `json:"top_paths"` // 范围内访问最多的页面
}

// uvExpr UV 统计口径：优先匿名访客标识，缺失时回退 IP
const uvExpr = "COUNT(DISTINCT COALESCE(NULLIF(visitor_id, ''), ip))"

// Create 写入一条访问记录
func (r *VisitRepository) Create(log *model.VisitLog) error {
	db := mysql.GetDB()
	if db == nil {
		return nil
	}
	return db.Create(log).Error
}

// Stats 统计概览（区间左闭右开 [start, end)）
func (r *VisitRepository) Stats(start, end time.Time) (*VisitStats, error) {
	stats := &VisitStats{
		Daily:    []VisitDailyPoint{},
		TopPaths: []VisitPathCount{},
	}
	db := mysql.GetDB()
	if db == nil {
		return stats, nil
	}

	// 累计（全部时间）
	if err := db.Model(&model.VisitLog{}).
		Select("COUNT(*) AS pv, "+uvExpr+" AS uv").
		Row().Scan(&stats.TotalPV, &stats.TotalUV); err != nil {
		return nil, err
	}

	// 筛选范围
	var rangePV, rangeUV int64
	if err := db.Model(&model.VisitLog{}).
		Select("COUNT(*) AS pv, "+uvExpr+" AS uv").
		Where("created_at >= ? AND created_at < ?", start, end).
		Row().Scan(&rangePV, &rangeUV); err != nil {
		return nil, err
	}
	stats.PV, stats.UV = rangePV, rangeUV

	// 今日
	now := time.Now()
	todayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	todayEnd := todayStart.AddDate(0, 0, 1)
	if err := db.Model(&model.VisitLog{}).
		Select("COUNT(*) AS pv, "+uvExpr+" AS uv").
		Where("created_at >= ? AND created_at < ?", todayStart, todayEnd).
		Row().Scan(&stats.TodayPV, &stats.TodayUV); err != nil {
		return nil, err
	}

	// 每日趋势
	var daily []VisitDailyPoint
	if err := db.Model(&model.VisitLog{}).
		Select("DATE_FORMAT(created_at, '%Y-%m-%d') AS date, COUNT(*) AS pv, "+uvExpr+" AS uv").
		Where("created_at >= ? AND created_at < ?", start, end).
		Group("DATE_FORMAT(created_at, '%Y-%m-%d')").
		Order("date ASC").
		Scan(&daily).Error; err != nil {
		return nil, err
	}
	stats.Daily = fillDailyPoints(start, end, daily)

	// 访问最多的页面（Top 5）
	if err := db.Model(&model.VisitLog{}).
		Select("path, COUNT(*) AS count").
		Where("created_at >= ? AND created_at < ?", start, end).
		Group("path").
		Order("count DESC").
		Limit(5).
		Scan(&stats.TopPaths).Error; err != nil {
		return nil, err
	}

	return stats, nil
}

// List 分页查询访问明细（区间左闭右开 [start, end)），按访问时间倒序
func (r *VisitRepository) List(start, end time.Time, page, pageSize int) ([]model.VisitLog, int64, error) {
	rows := []model.VisitLog{}
	db := mysql.GetDB()
	if db == nil {
		return rows, 0, nil
	}

	query := db.Model(&model.VisitLog{}).Where("created_at >= ? AND created_at < ?", start, end)

	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}

	if err := query.Order("id DESC").
		Offset((page - 1) * pageSize).
		Limit(pageSize).
		Find(&rows).Error; err != nil {
		return nil, 0, err
	}
	return rows, total, nil
}

// fillDailyPoints 补齐区间内没有访问的日期，保证趋势图连续
func fillDailyPoints(start, end time.Time, rows []VisitDailyPoint) []VisitDailyPoint {
	byDate := make(map[string]VisitDailyPoint, len(rows))
	for _, row := range rows {
		byDate[row.Date] = row
	}

	out := make([]VisitDailyPoint, 0, len(rows))
	for day := start; day.Before(end); day = day.AddDate(0, 0, 1) {
		key := day.Format("2006-01-02")
		if point, ok := byDate[key]; ok {
			out = append(out, point)
			continue
		}
		out = append(out, VisitDailyPoint{Date: key})
	}
	return out
}
