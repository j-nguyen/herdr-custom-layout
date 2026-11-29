# Herdr task titles

If you are the primary agent for this task and `HC_TERMINAL_ID` is set and nonempty, publish a short, specific title for the current work. For example:

```sh
hc label "$HC_TERMINAL_ID" 'task.title=Fix login redirect'
```

Update the label when the task changes and keep it at completion so the tab still identifies the work. Subagents leave the label alone. To opt out of the explicit title and return to the terminal title, clear the label:

```sh
hc label "$HC_TERMINAL_ID" 'task.title='
```
