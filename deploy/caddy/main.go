// Caddy with its standard modules: the same program as the official release, built here so that
// go.mod can pick patched dependencies before Caddy publishes a release with them.
package main

import (
	_ "time/tzdata"

	caddycmd "github.com/caddyserver/caddy/v2/cmd"

	_ "github.com/caddyserver/caddy/v2/modules/standard"
)

func main() {
	caddycmd.Main()
}
