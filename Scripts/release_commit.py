"""Atomically publish release metadata using a GitHub noreply identity."""
import argparse
import base64
import json
import os
import subprocess
import sys


def api(endpoint, payload=None, method=None):
    command = ["gh", "api", endpoint]
    if method:
        command += ["--method", method]
    if payload is not None:
        command += ["--input", "-"]
    result = subprocess.check_output(command, text=True, input=json.dumps(payload) if payload is not None else None)
    return json.loads(result)


def publish(repository, branch, head, message, additions, hosted):
    if hosted:
        # The workflow token attributes this verified commit to github-actions[bot].
        query = """mutation ($input: CreateCommitOnBranchInput!) {
          createCommitOnBranch(input: $input) { commit { oid } }
        }"""
        fields = {"branch": {"repositoryNameWithOwner": repository, "branchName": branch},
                  "expectedHeadOid": head, "message": {"headline": message}, "fileChanges": {"additions": additions}}
        result = api("graphql", {"query": query, "variables": {"input": fields}})
        return result["data"]["createCommitOnBranch"]["commit"]["oid"]

    # GraphQL always selects the signed-in person's GitHub email. With a local
    # gh login, use the Git Data API to specify their noreply address explicitly.
    account = api("user")
    identity = {"name": account["login"], "email": f'{account["id"]}+{account["login"]}@users.noreply.github.com'}
    git = f"repos/{repository}/git"
    parent = api(f"{git}/commits/{head}")
    files = [{"path": f["path"], "mode": "100644", "type": "blob",
              "content": base64.b64decode(f["contents"], validate=True).decode("utf-8")} for f in additions]
    tree = api(f"{git}/trees", {"base_tree": parent["tree"]["sha"], "tree": files})
    commit = api(f"{git}/commits", {"message": message, "tree": tree["sha"], "parents": [head],
                                   "author": identity, "committer": identity})
    # A concurrent commit makes this non-fast-forward, so the caller retries from the new head.
    api(f"{git}/refs/heads/{branch}", {"sha": commit["sha"], "force": False}, "PATCH")
    return commit["sha"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("branch")
    parser.add_argument("head")
    parser.add_argument("message")
    args = parser.parse_args()
    print(publish(os.environ["GITHUB_REPOSITORY"], args.branch, args.head, args.message,
                  json.load(sys.stdin), os.environ.get("GITHUB_ACTIONS") == "true"))
