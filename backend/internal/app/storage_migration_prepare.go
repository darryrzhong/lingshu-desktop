package app

import (
	"context"
	"fmt"
)

func (s *Service) PrepareStorageMigration(_ context.Context) (func(), error) {
	workers := s.backgroundWorkers()
	if !workers.PauseIfIdle() {
		return nil, fmt.Errorf("仍有 %d 个后台任务正在运行，请先在画布任务面板取消或等待完成，再迁移。当前目录未更改，项目和素材仍可使用", workers.ActiveTaskCount())
	}
	return workers.Resume, nil
}
