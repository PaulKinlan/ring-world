# Weather GPU check (#5321)

The documented CLI loads the declarative weather spec, but only the direct script calls the weather validator. The CLI needs to collect the flash scene and reject invalid measurements too.
