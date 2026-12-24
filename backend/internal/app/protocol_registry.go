package app

import (
	"infinite-canvas/backend/internal/protocol"
)

func (s *Service) protocolRegistry() *protocol.Registry {
	reg, _ := protocol.NewRegistry()
	return reg
}

func (s *operationSession) ProtocolRegistry() *protocol.Registry {
	return s.service.protocolRegistry()
}
