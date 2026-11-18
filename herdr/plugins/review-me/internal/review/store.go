// Package review holds the reviewer's comments: what they are attached to,
// how they are kept on disk, and the text that is handed to the agent.
package review

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
)

// Side says which version of the file a comment's line numbers belong to.
type Side string

const (
	New Side = "new" // the version after the change
	Old Side = "old" // the version before it; only for comments on removed lines
)

// Comment is one remark on a line or a range of lines.
type Comment struct {
	ID      int      `json:"id"`
	Path    string   `json:"path"`
	Side    Side     `json:"side"`
	Start   int      `json:"start"`
	End     int      `json:"end"`
	Snippet []string `json:"snippet"` // the lines as they were, each with its diff sign in front
	Text    string   `json:"text"`
	Sent    bool     `json:"sent,omitempty"` // already handed to the agent
}

// Store keeps the comments of one checkout, in memory and in a file that is
// rewritten on every change, so closing the pane never loses them.
type Store struct {
	path     string // "" keeps the comments in memory only
	nextID   int
	comments []Comment
}

type storeFile struct {
	NextID   int       `json:"next_id"`
	Comments []Comment `json:"comments"`
}

// Open loads the comments saved at path. A missing file is an empty store. A
// file that cannot be read is an error and is left untouched.
func Open(path string) (*Store, error) {
	s := &Store{path: path, nextID: 1}
	if path == "" {
		return s, nil
	}
	content, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	var file storeFile
	if err := json.Unmarshal(content, &file); err != nil {
		return nil, fmt.Errorf("the saved comments cannot be read (%s): %w", path, err)
	}
	s.comments = file.Comments
	s.nextID = max(1, file.NextID)
	for _, c := range s.comments {
		s.nextID = max(s.nextID, c.ID+1)
	}
	return s, nil
}

func clone(c Comment) Comment {
	c.Snippet = append([]string(nil), c.Snippet...)
	return c
}

// All returns every comment, ordered by file and then by line.
func (s *Store) All() []Comment {
	out := make([]Comment, len(s.comments))
	for i, c := range s.comments {
		out[i] = clone(c)
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		switch {
		case a.Path != b.Path:
			return a.Path < b.Path
		case a.Start != b.Start:
			return a.Start < b.Start
		}
		return a.ID < b.ID
	})
	return out
}

// For returns the comments on one file.
func (s *Store) For(path string) []Comment {
	var out []Comment
	for _, c := range s.All() {
		if c.Path == path {
			out = append(out, c)
		}
	}
	return out
}

// Unsent returns the comments that have not been handed to the agent yet.
func (s *Store) Unsent() []Comment {
	var out []Comment
	for _, c := range s.All() {
		if !c.Sent {
			out = append(out, c)
		}
	}
	return out
}

// Add saves a new comment and returns it with its id.
func (s *Store) Add(c Comment) (Comment, error) {
	c = clone(c)
	c.ID = s.nextID
	s.nextID++
	s.comments = append(s.comments, c)
	return clone(c), s.save()
}

func (s *Store) find(id int) (int, error) {
	for i, c := range s.comments {
		if c.ID == id {
			return i, nil
		}
	}
	return 0, fmt.Errorf("there is no comment %d", id)
}

// Update replaces a comment's text. A comment that had been sent becomes
// unsent again: what the agent has is the old text.
func (s *Store) Update(id int, text string) error {
	i, err := s.find(id)
	if err != nil {
		return err
	}
	s.comments[i].Text = text
	s.comments[i].Sent = false
	return s.save()
}

// Delete removes a comment.
func (s *Store) Delete(id int) error {
	i, err := s.find(id)
	if err != nil {
		return err
	}
	s.comments = append(s.comments[:i], s.comments[i+1:]...)
	return s.save()
}

// MarkSent records that comments have been handed to the agent.
func (s *Store) MarkSent(ids []int) error {
	sent := map[int]bool{}
	for _, id := range ids {
		sent[id] = true
	}
	for i := range s.comments {
		if sent[s.comments[i].ID] {
			s.comments[i].Sent = true
		}
	}
	return s.save()
}

// ClearSent removes the comments that were already sent.
func (s *Store) ClearSent() error {
	kept := s.comments[:0]
	for _, c := range s.comments {
		if !c.Sent {
			kept = append(kept, c)
		}
	}
	s.comments = kept
	return s.save()
}

// save rewrites the file so that a reader sees the old or the new content,
// never part of each.
func (s *Store) save() error {
	if s.path == "" {
		return nil
	}
	content, err := json.MarshalIndent(storeFile{NextID: s.nextID, Comments: s.comments}, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(s.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	temp, err := os.CreateTemp(dir, filepath.Base(s.path)+".tmp-*") // created with mode 0600
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name()) // a no-op once the rename has happened
	if _, err := temp.Write(content); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(temp.Name(), s.path)
}
