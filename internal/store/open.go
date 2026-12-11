package store

import (
	"context"
	"fmt"

	"github.com/cslecours/ontherecord/internal/config"
)

// Open initializes the PostgreSQL store based on cfg.
func Open(ctx context.Context, cfg config.DatabaseConfig) (Store, error) {
	if cfg.Driver != "" && cfg.Driver != "postgres" {
		return nil, fmt.Errorf("unsupported database driver %q (PostgreSQL is required)", cfg.Driver)
	}
	return OpenPostgres(ctx, cfg.DSN)
}
