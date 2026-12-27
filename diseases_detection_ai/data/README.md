# Leaf photos

The training photos are no longer tracked in Git. They are still in the project's history. To get them back, run this from the repository root:

```sh
git restore --source=8fb03ab -- diseases_detection_ai/data/processed
```

Git ignores the restored `train`, `val` and `test` folders. You need them only to train or evaluate the disease model, not to run the app.
