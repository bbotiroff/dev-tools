package env_test

func env(values map[string]string) func(string) string {
	return func(key string) string { return values[key] }
}
