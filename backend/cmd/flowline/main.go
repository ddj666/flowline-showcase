package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
)

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(args []string) int {
	if len(args) == 0 {
		printUsage(os.Stderr)
		return 2
	}
	command, options := args[0], args[1:]
	switch command {
	case "-h", "--help", "help":
		printUsage(os.Stdout)
		return 0
	case "api":
		return runAPI(options)
	case "notifications", "publish-notifications", "consume-notifications":
		return runNotifications(command, options)
	case "initialize":
		return runInitialize(options)
	case "demo":
		return runDemo(options)
	case "check-consistency":
		return runCheckConsistency(options)
	case "replay-notifications":
		return runReplayNotifications(options)
	case "contract-export":
		return runContractExport(options)

	default:
		fmt.Fprintln(os.Stderr, "unknown Flowline subcommand")
		printUsage(os.Stderr)
		return 2
	}
}

func printUsage(output io.Writer) {
	fmt.Fprintln(output, "Usage: flowline <command> [options]")
	fmt.Fprintln(output, "Commands: api, notifications, publish-notifications, consume-notifications, initialize, demo, check-consistency, replay-notifications, contract-export")
}

func parseFlags(flags *flag.FlagSet, args []string) (int, bool) {
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0, false
		}
		return 2, false
	}
	return 0, true
}
