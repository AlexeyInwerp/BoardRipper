package databank

import (
	"context"
	"strings"
)

// Queries behind the board lookup (package lookup, GET /api/lookup): files by
// board number, by library folder, and by the words in their names.

const fileColumns = `id, path, filename, extension, file_type, size, mod_time, scan_time,
	board_number, manufacturer, model, format_id, part_count, net_count, donor_pool, has_preview,
	board_manufacturer, resolution_status, board_uuid, board_color, board_color_hex, content_hash,
	edited_from, edited_copy`

// squashedBoardNumber is board_number with its separators removed, so
// "NM-D711" and "NMD711" compare equal. Numbers are stored upper-case.
const squashedBoardNumber = `replace(replace(replace(replace(board_number,'-',''),'.',''),' ',''),'_','')`

func (db *DB) queryFiles(ctx context.Context, query string, args ...any) ([]FileRecord, error) {
	rows, err := db.reader.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var files []FileRecord
	for rows.Next() {
		f, err := db.scanFile(rows)
		if err != nil {
			return nil, err
		}
		files = append(files, *f)
	}
	return files, rows.Err()
}

// squashNumber mirrors squashedBoardNumber for a Go string.
func squashNumber(s string) string {
	return strings.NewReplacer("-", "", ".", "", " ", "", "_", "").Replace(strings.ToUpper(strings.TrimSpace(s)))
}

// FilesForBoardNumbers returns the board and PDF files that carry one of the
// given board numbers, whatever the separators, plus — for a number passed in
// withRevisions — the files of its revisions ("820-02016" also finds
// "820-02016-A"). Ordered by file name.
func (db *DB) FilesForBoardNumbers(ctx context.Context, numbers []string, withRevisions []string) ([]FileRecord, error) {
	if len(numbers) == 0 && len(withRevisions) == 0 {
		return nil, nil
	}
	var conds []string
	var args []any
	seen := map[string]bool{}
	var marks []string
	for _, n := range append(append([]string{}, numbers...), withRevisions...) {
		s := squashNumber(n)
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		marks = append(marks, "?")
		args = append(args, s)
	}
	if len(marks) > 0 {
		conds = append(conds, squashedBoardNumber+` IN (`+strings.Join(marks, ",")+`)`)
	}
	for _, n := range withRevisions {
		up := strings.ToUpper(strings.TrimSpace(n))
		if up == "" {
			continue
		}
		// "820-02016-" ≤ number < "820-02016." — '.' follows '-' in ASCII.
		conds = append(conds, `(board_number >= ? AND board_number < ?)`)
		args = append(args, up+"-", up+".")
	}
	if len(conds) == 0 {
		return nil, nil
	}
	// INDEXED BY: without ANALYZE statistics the planner may walk the
	// file_type index instead — every board and PDF row rather than the ones
	// that carry a number (7 ms against ~50 ms on a 120,000-row library).
	query := `SELECT ` + fileColumns + ` FROM files INDEXED BY idx_files_board_number
	          WHERE board_number > '' AND file_type IN ('board','pdf') AND (` + strings.Join(conds, " OR ") + `)
	          ORDER BY filename COLLATE NOCASE, id`
	return db.queryFiles(ctx, query, args...)
}

// BoardFilesForLibraryKey returns the board files the library files under
// the given name (case ignored): the top-level folder of the path, the
// manufacturer column, or the model column (a model code such as GA503QS).
func (db *DB) BoardFilesForLibraryKey(ctx context.Context, key string, limit int) ([]FileRecord, error) {
	key = strings.TrimSpace(key)
	if key == "" {
		return nil, nil
	}
	query := `SELECT ` + fileColumns + ` FROM files
	          WHERE file_type = 'board'
	            AND (manufacturer = ? COLLATE NOCASE
	                 OR model = ? COLLATE NOCASE
	                 OR lower(substr(path, 1, length(?))) = lower(?))
	          ORDER BY filename COLLATE NOCASE, id LIMIT ?`
	prefix := key + "/"
	return db.queryFiles(ctx, query, key, key, prefix, prefix, limit)
}

// BoardFilesMatching returns the board files whose path, model, board number
// or manufacturer contains every one of the given words (case ignored, plain
// substring — the caller applies the finer whole-number rule). Words must be
// letters and digits only.
func (db *DB) BoardFilesMatching(ctx context.Context, words []string, limit int) ([]FileRecord, error) {
	if len(words) == 0 {
		return nil, nil
	}
	const hay = `(path || ' ' || coalesce(model,'') || ' ' || coalesce(board_number,'') || ' ' || coalesce(manufacturer,''))`
	query := `SELECT ` + fileColumns + ` FROM files WHERE file_type = 'board'`
	args := make([]any, 0, len(words)+1)
	for _, w := range words {
		query += ` AND ` + hay + ` LIKE ?`
		args = append(args, "%"+w+"%")
	}
	query += ` ORDER BY filename COLLATE NOCASE, id LIMIT ?`
	args = append(args, limit)
	return db.queryFiles(ctx, query, args...)
}
