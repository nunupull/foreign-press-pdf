"""Shared LaTeX escaping and command formatting helpers."""

TEX_SPECIAL = str.maketrans({
    "\\": r"\textbackslash{}",
    "{": r"\{",
    "}": r"\}",
    "$": r"\$",
    "&": r"\&",
    "#": r"\#",
    "%": r"\%",
    "_": r"\_",
    "~": r"\textasciitilde{}",
    "^": r"\textasciicircum{}",
})


def plain(text):
    return text.translate(TEX_SPECIAL)


def command(name, *args):
    return "\\" + name + "".join("{" + arg + "}" for arg in args)
